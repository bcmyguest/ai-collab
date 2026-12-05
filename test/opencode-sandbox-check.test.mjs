// The host check that a project's OpenCode sandbox loads the temmo MCP server, against the fake openshell.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkOpencodeSandboxMcp, judge, mcpStatus } from "../runner/opencode-sandbox-check.ts";
import { opencodeSandboxName } from "../lib/sandbox.ts";
import { opencodeSandboxMcpEntry } from "../lib/sandbox-app.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
const MCP = path.join(HERE, "..", "scripts", "temmo-mcp.mjs");
chmodSync(OPENSHELL, 0o755);

// A fake box holding the staged node, an opencode.json whose mcp key mcp(box) builds, and the serve password.
function lab(t, mcp) {
  const home = tempDir(t, "temmo-oc-check-");
  const box = path.join(home, "sandboxes", opencodeSandboxName("demo"));
  mkdirSync(path.join(box, "tools", "node", "bin"), { recursive: true });
  symlinkSync(process.execPath, path.join(box, "tools", "node", "bin", "node"));
  mkdirSync(path.join(box, "home", ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(box, "home", ".config", "opencode", "opencode.json"), JSON.stringify({ mcp: mcp(box) }));
  mkdirSync(path.join(box, "home", ".opencode-serve"), { recursive: true });
  writeFileSync(path.join(box, "home", ".opencode-serve", "password"), "pw");
  const env = { PATH: process.env.PATH, HOME: home, TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_STATE: path.join(home, "openshell.json") };
  // The fake points the staged libraries into the box; the host node still needs its own.
  if (process.env.LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH;
  return { env };
}

// Stands in for `opencode serve`'s /api/mcp behind its password.
async function serve(t, body) {
  const auth = `Basic ${Buffer.from("opencode:pw").toString("base64")}`;
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== auth) { res.writeHead(401); return res.end(); }
    res.writeHead(req.url === "/api/mcp" ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return server.address().port;
}

// The staged entry with host paths, as the box's node and app copy are the host's here.
function entryFor(box) {
  const { LD_LIBRARY_PATH: _lib, ...environment } = opencodeSandboxMcpEntry("demo").environment;
  return { ...opencodeSandboxMcpEntry("demo"), command: [process.execPath, MCP, "opencode"], environment: { ...environment, XDG_CONFIG_HOME: path.join(box, "home", ".config") } };
}

test("a flat mcp.temmo entry starts the real temmo MCP server in the box, lists its tools and answers list_agents", async (t) => {
  const { env } = lab(t, (box) => ({ temmo: entryFor(box) }));
  const port = await serve(t, { data: { temmo: { status: "connected" } } });
  const result = await checkOpencodeSandboxMcp({ project: "demo", env, port });
  assert.equal(result.sandbox, "aic-oc-demo");
  assert.deepEqual(result.checks.map((c) => [c.name, c.ok]), [["config", true], ["tools", true], ["call", true], ["server", true]], JSON.stringify(result.checks));
  assert.equal(result.ok, true);
});

test("an entry under mcp.servers, which opencode 2.2.6 ignores, fails the config check and the server check", async (t) => {
  const { env } = lab(t, (box) => ({ servers: { temmo: entryFor(box) } }));
  const port = await serve(t, { data: {} });
  const result = await checkOpencodeSandboxMcp({ project: "demo", env, port });
  const by = Object.fromEntries(result.checks.map((c) => [c.name, c]));
  assert.equal(result.ok, false);
  assert.match(by.config.detail, /mcp\.servers/);
  assert.equal(by.tools.ok, false);
  assert.equal(by.server.ok, false);
  assert.match(by.server.detail, /does not list temmo/);
});

test("judge tells the operator to open a session when no opencode server answers", () => {
  const server = judge({ config: { flat: ["temmo"], servers: null }, mcp: null, api: { error: "fetch failed" } }).find((c) => c.name === "server");
  assert.equal(server.ok, false);
  assert.match(server.detail, /open an OpenCode session in OpenShell first/);
});

test("mcpStatus reads the map, bare and list forms of /api/mcp", () => {
  assert.equal(mcpStatus({ data: { temmo: { status: "connected" } } }, "temmo"), "connected");
  assert.equal(mcpStatus({ temmo: { status: "failed", error: "x" } }, "temmo"), "failed");
  assert.equal(mcpStatus({ data: [{ name: "temmo", status: "connected" }] }, "temmo"), "connected");
  assert.equal(mcpStatus({ data: {} }, "temmo"), "");
});
