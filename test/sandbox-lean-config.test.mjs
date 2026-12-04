// What a sandboxed session loads beside the ai-collab MCP servers: nothing from the host's user config, and no vendor connectors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CODEX_SANDBOX_FEATURES } from "../lib/builder/policy.ts";
import { codexFeaturesToml, codexMcpToml, opencodeSandboxMcpEntry, piSandboxMcpJson } from "../lib/sandbox-app.ts";
import { boxedMcpServers } from "../runner/adapters/claude.ts";
import { sessionMcpServers } from "../runner/adapters/cursor.mjs";
import { sandboxConfig } from "../runner/adapters/opencode-sandbox.ts";

const tomlTables = (toml) => [...toml.matchAll(/^\[([^\]]+)\]$/gm)].map((m) => m[1]);

test("a sandboxed Codex turns off ChatGPT connectors and remote plugins and declares only the ai-collab servers", () => {
  const toml = codexMcpToml("demo");
  assert.match(toml, /^\[features\]\napps = false\nplugins = false\n/);
  assert.deepEqual(tomlTables(toml).filter((t) => !t.endsWith(".env")), ["features", 'mcp_servers."ai-collab"', 'mcp_servers."ai-collab-code"']);
});

test("a Codex builder's features keep the lockdown beside its hooks", () => {
  assert.deepEqual(CODEX_SANDBOX_FEATURES, { apps: false, plugins: false });
  assert.equal(codexFeaturesToml({ hooks: true }), "[features]\napps = false\nplugins = false\nhooks = true\n");
});

test("a sandboxed Claude gets only the ai-collab servers", () => {
  assert.deepEqual(Object.keys(boxedMcpServers("demo")), ["ai-collab", "ai-collab-code"]);
});

test("a sandboxed OpenCode drops the host's plugins, MCP servers and instructions", () => {
  const host = { plugin: ["host-plugin"], mcp: { pulsar: { type: "local", command: ["pulsar"] } }, instructions: ["~/notes.md"], provider: {} };
  const { config } = sandboxConfig(host);
  assert.equal(config.plugin, undefined);
  assert.equal(config.mcp, undefined);
  assert.equal(config.instructions, undefined);
  assert.equal(opencodeSandboxMcpEntry("demo").enabled, true);
});

test("a sandboxed pi's mcp.json and a sandboxed Cursor session name only the ai-collab server", () => {
  assert.deepEqual(Object.keys(JSON.parse(piSandboxMcpJson("demo")).mcpServers), ["ai-collab"]);
  assert.deepEqual(sessionMcpServers({ place: "openshell", project: "demo" }).map((s) => s.name), ["ai-collab"]);
});
