// A runner session in OpenShell gets the staged ai-collab MCP servers, the host bus config and token, and its own address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeAdapter } from "../runner/adapters/claude.ts";
import codexAdapter from "../runner/adapters/codex.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { BUS_URL } from "../lib/builder/policy.ts";
import { sessionLabel } from "../lib/config.ts";
import { harnessSandboxName } from "../lib/sandbox.ts";
import { permissionSettings } from "../runner/contract.ts";
import { fakeClaudeQuery } from "./helpers/fake-claude-query.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
const APP_SERVER = path.join(HERE, "helpers", "fake-codex-app-server.mjs");
const NODE_IN = "/sandbox/tools/node/bin/node";
const MCP_IN = "/sandbox/tools/ai-collab/scripts/ai-collab-mcp.mjs";
chmodSync(OPENSHELL, 0o755);

// A host worktree, logins, a host bus token named by defaults.json, a fake Claude binary and Codex tree.
function lab() {
  const home = tempDir(fileEnd, "ai-collab-openshell-mcp-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "a.txt"), "a\n");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(path.join(home, ".claude", ".credentials.json"), "{}\n", { mode: 0o600 });
  const config = path.join(home, ".config", "ai-collab");
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "token"), "bus-secret\n", { mode: 0o600 });
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ tokenFile: path.join(config, "token") }));
  const tree = path.join(home, "codex-release");
  mkdirSync(path.join(tree, "bin"), { recursive: true });
  writeFileSync(path.join(tree, "bin", "codex"), `#!/bin/sh\nexec "${process.execPath}" "${APP_SERVER}" "$@"\n`, { mode: 0o755 });
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home, AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_CODEX_TREE: tree, AI_COLLAB_CLAUDE_BIN: claude,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_CODEX_LOG: path.join(home, "codex.log"),
  };
  return { home, root, env };
}

const box = (t, name, ...rest) => path.join(t.home, "sandboxes", name, ...rest);
const ctx = () => ({ emit: () => {}, log: () => {}, signal: new AbortController().signal });
const options = (t, harness) => ({ project: "demo", cwd: t.root, place: "openshell", permissionMode: "auto", permission: permissionSettings(harness, "auto", "openshell").settings, env: t.env });

test("a boxed Claude query gets only the staged ai-collab servers: staged node, staged script, no empty plugin root", async () => {
  const t = lab();
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: createClaudeSandbox({ env: t.env }) });
  const handle = await adapter.open(options(t, "claude"), ctx());
  try {
    const { mcpServers, strictMcpConfig, mcpServersDelivery } = fake.queries[0].options;
    assert.equal(strictMcpConfig, true, "the repo's .mcp.json and plugins stay out");
    assert.equal(mcpServersDelivery, "initialize");
    const bus = mcpServers["ai-collab"];
    assert.equal(bus.type, "stdio");
    assert.equal(bus.command, NODE_IN);
    assert.deepEqual(bus.args, [MCP_IN, "claude"]);
    assert.deepEqual(bus.env, { AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "claude" });
    for (const server of Object.values(mcpServers)) {
      assert.equal(server.command, NODE_IN);
      for (const arg of server.args) assert.ok(!arg.startsWith("/scripts/") && !arg.includes("${"), `no empty-root arg: ${arg}`);
      assert.ok(existsSync(box(t, harnessSandboxName("claude", "demo"), server.args[0].replace(/^\/sandbox\//, ""))), `${server.args[0]} is staged`);
    }
  } finally {
    await handle.close();
  }
});

test("a Claude sandbox gets the host bus config and token file, keeps its login, and the first send names the address", async () => {
  const t = lab();
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: createClaudeSandbox({ env: t.env }) });
  const handle = await adapter.open(options(t, "claude"), ctx());
  try {
    const name = harnessSandboxName("claude", "demo");
    const defaults = JSON.parse(readFileSync(box(t, name, "home", ".config", "ai-collab", "defaults.json"), "utf8"));
    assert.equal(defaults.url, BUS_URL);
    assert.equal(defaults.tokenFile, "/sandbox/home/.config/ai-collab/ntfy-token");
    assert.equal(readFileSync(box(t, name, "home", ".config", "ai-collab", "ntfy-token"), "utf8"), "bus-secret\n");
    const [project] = JSON.parse(readFileSync(box(t, name, "home", ".config", "ai-collab", "projects.json"), "utf8"));
    assert.deepEqual([project.root, project.project, project.url], ["/sandbox/work", "demo", BUS_URL]);
    assert.ok(existsSync(box(t, name, "home", ".claude", ".credentials.json")), "the login survives the config upload");
    assert.ok(!readFileSync(t.env.FAKE_OPENSHELL_LOG, "utf8").includes("bus-secret"), "the token never reaches argv");

    const label = sessionLabel(handle.nativeId);
    const inputs = fake.queries[0].prompt[Symbol.asyncIterator]();
    await handle.send({ text: "hello" });
    const first = (await inputs.next()).value.message.content;
    assert.equal(first, `hello\n\n[ai-collab] Your address is claude#${label}; pass session "${label}" to ai-collab tools.`);
  } finally {
    await handle.close();
  }
});

test("a Codex sandbox home gets a config.toml whose ai-collab server runs the staged node and script", async () => {
  const t = lab();
  const adapter = codexAdapter({ env: t.env });
  try {
    const handle = await adapter.open(options(t, "codex"), ctx());
    const name = harnessSandboxName("codex", "demo");
    const toml = readFileSync(box(t, name, "home", ".codex", "config.toml"), "utf8");
    assert.match(toml, /\[mcp_servers\."ai-collab"\]\ncommand = "\/sandbox\/tools\/node\/bin\/node"\nargs = \["\/sandbox\/tools\/ai-collab\/scripts\/ai-collab-mcp\.mjs","codex"\]/);
    assert.match(toml, /AI_COLLAB_PEER = "codex"/);
    assert.match(toml, /AI_COLLAB_PROJECT = "demo"/);
    assert.ok(existsSync(box(t, name, "tools", "ai-collab", "scripts", "ai-collab-mcp.mjs")));
    assert.ok(existsSync(box(t, name, "home", ".config", "ai-collab", "defaults.json")));
    await handle.close();
  } finally {
    await adapter.shutdown();
  }
});
