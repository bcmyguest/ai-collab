// pi in OpenShell: the MCP config a sandbox gets, its models.json and policy, the uploaded install, and a boxed adapter start.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PERMISSION_TABLE } from "../runner/contract.ts";
import { createPiAdapter } from "../runner/adapters/pi.ts";
import { PI_EXTENSION_IN, piInstall, piPolicy, piSandboxEnv, sandboxPiModels } from "../runner/adapters/pi-sandbox.ts";
import { MCP_IN, NODE_IN, PI_AGENT_IN, piSandboxMcpJson } from "../lib/sandbox-app.ts";
import { hostMcpServer } from "../lib/pi-extension.mjs";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi.mjs", import.meta.url));
const HALOGEN = { providers: { halogen: { baseUrl: "http://127.0.0.1:8731/v1", api: "openai-completions", apiKey: "k", models: [{ id: "m" }] }, remote: { baseUrl: "https://api.example.com/v1" } } };

test("the host MCP entry runs this app's server under pi's node, its tools declared directly", () => {
  const server = hostMcpServer("/usr/bin/node");
  assert.equal(server.command, "/usr/bin/node");
  assert.match(server.args[0], /\/scripts\/ai-collab-mcp\.mjs$/);
  assert.equal(server.args[1], "pi");
  assert.equal(server.env.AI_COLLAB_PEER, "pi");
  assert.equal(server.exposure, "direct");
});

test("a sandbox's mcp.json runs the staged server under the staged node, for the project, with direct exposure", () => {
  const { mcpServers } = JSON.parse(piSandboxMcpJson("demo"));
  assert.deepEqual(Object.keys(mcpServers), ["ai-collab"]);
  const server = mcpServers["ai-collab"];
  assert.equal(server.command, NODE_IN);
  assert.deepEqual(server.args, [MCP_IN, "pi"]);
  assert.equal(server.exposure, "direct");
  assert.equal(server.env.AI_COLLAB_PROJECT, "demo");
  assert.equal(server.env.AI_COLLAB_PEER, "pi");
  assert.equal(server.env.XDG_CONFIG_HOME, "/sandbox/home/.config");
  assert.equal(PI_AGENT_IN, "/sandbox/home/.pi/agent");
});

test("a host loopback provider points at host.openshell.internal and the policy opens only its port and the remote hosts", () => {
  const { models, ports, hosts } = sandboxPiModels(HALOGEN);
  assert.equal(models.providers.halogen.baseUrl, "http://host.openshell.internal:8731/v1");
  assert.equal(models.providers.remote.baseUrl, "https://api.example.com/v1");
  assert.equal(HALOGEN.providers.halogen.baseUrl, "http://127.0.0.1:8731/v1", "the host config is left alone");
  assert.deepEqual(ports, [8731]);
  assert.deepEqual(hosts, ["api.example.com"]);
  const policy = piPolicy({ ports, hosts });
  assert.deepEqual(Object.keys(policy.network_policies).sort(), ["ai_collab", "packages", "pi_providers"]);
  assert.deepEqual(policy.network_policies.pi_providers.endpoints.map((e) => `${e.host}:${e.port}`), ["host.openshell.internal:8731", "api.example.com:443"]);
  assert.deepEqual(policy.network_policies.pi_providers.binaries, [{ path: NODE_IN }]);
  assert.equal(policy.network_policies.ai_collab.endpoints[0].port, 8794);
  assert.equal(piPolicy({ ports: [], hosts: [] }).network_policies.pi_providers, undefined);
});

test("the uploaded install is the pi package tree under a version dir, run by the staged node", () => {
  const tree = path.join(tempDir({ after }, "ai-collab-pi-tree-"), "pi-coding-agent");
  mkdirSync(tree, { recursive: true });
  writeFileSync(path.join(tree, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.7.0", bin: { pi: "dist/bundle/cli.js" } }));
  const inst = piInstall({ AI_COLLAB_PI_TREE: tree, PATH: "" });
  assert.equal(inst.local, tree);
  assert.equal(inst.dir, "/sandbox/pi/1.7.0");
  assert.equal(inst.bin, "/sandbox/pi/1.7.0/pi-coding-agent/dist/bundle/cli.js");
  assert.deepEqual(inst.launch, [NODE_IN, inst.bin]);
  assert.deepEqual(inst.binaries, [NODE_IN]);
  assert.throws(() => piInstall({ AI_COLLAB_PI_TREE: path.dirname(tree), PATH: "" }), /npm i -g @earendil-works\/pi-coding-agent@\^1\.7/);
  assert.match(harnessSandboxName("pi", "demo"), /^aic-pi-/);
});

test("the sandboxed pi env keeps no host path or secret", () => {
  const vars = piSandboxEnv({ HOME: "/home/x", OPENAI_API_KEY: "s", AI_COLLAB_PROJECT: "demo", AI_COLLAB_PARENT: "claude#1" }, { approvals: "AI_COLLAB_PI_APPROVALS", managed: true });
  assert.equal(vars.HOME, "/sandbox/home");
  assert.equal(vars.PI_CODING_AGENT_DIR, PI_AGENT_IN);
  assert.equal(vars.PI_OFFLINE, "1");
  assert.equal(vars.AI_COLLAB_OWNED, "pi");
  assert.equal(vars.AI_COLLAB_PI_APPROVALS, "1");
  assert.equal(vars.AI_COLLAB_PROJECT, "demo");
  assert.equal(vars.AI_COLLAB_PARENT, "claude#1");
  assert.equal(vars.OPENAI_API_KEY, undefined);
});

test("place openshell runs pi through the sandbox box with the staged extension, and close lands and releases it", async () => {
  const dir = tempDir({ after }, "ai-collab-pi-box-");
  const logFile = path.join(dir, "pi.log");
  const env = { PATH: process.env.PATH, FAKE_PI_LOG: logFile };
  const calls = [];
  // A box whose argv runs the fake pi under env with the sandbox vars, as `openshell sandbox exec --env` would.
  const sandbox = {
    openshell: "openshell",
    async open(opts) {
      calls.push(["open", opts.project, opts.cwd, opts.resume === true]);
      return {
        name: "aic-pi-demo", workdir: "/sandbox/work/x",
        argv: (args, vars) => { calls.push(["argv", args, vars]); return ["/usr/bin/env", ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), process.execPath, FAKE_PI, ...args]; },
        syncBack: async () => { calls.push(["syncBack"]); return true; },
        close: async () => { calls.push(["close"]); return true; },
      };
    },
    restore() {}, release: async () => true,
  };
  const adapter = createPiAdapter({ env, stateDir: dir, bin: FAKE_PI, sandbox });
  assert.ok(adapter.capabilities.places.includes("openshell"));
  assert.equal(adapter.capabilities.openshellTeams, false);
  const ctx = { emit: () => {}, log: () => {}, signal: new AbortController().signal };
  const handle = await adapter.open({ project: "demo", cwd: dir, permissionMode: "full-access", permission: PERMISSION_TABLE.pi["full-access"], place: "openshell", env }, ctx);
  try {
    assert.deepEqual(calls[0], ["open", "demo", dir, false]);
    const [, args, vars] = calls[1];
    assert.deepEqual(args.slice(0, 4), ["--mode", "rpc", "-e", PI_EXTENSION_IN]);
    assert.equal(vars.PI_CODING_AGENT_DIR, PI_AGENT_IN);
    await until(() => { try { return readFileSync(logFile, "utf8").includes('"owned":"pi"'); } catch { return false; } }, "pi started in the box");
    await handle.syncBack();
  } finally {
    await handle.close();
  }
  assert.deepEqual(calls.slice(2).map((c) => c[0]), ["syncBack", "close"]);
});
