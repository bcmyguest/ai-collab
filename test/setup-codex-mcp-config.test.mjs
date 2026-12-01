import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureCodexMcpServers, setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

// Codex VS Code loads a plugin's hooks and skills but not its mcpServers, so interactive
// sessions only get the bus tools when config.toml declares them too.

test("ensureCodexMcpServers writes a missing config.toml with both servers at the plugin copy", (t) => {
  const home = tempDir(t, "aic-codex-cfg-");
  const file = path.join(home, ".codex", "config.toml");
  const pluginDir = path.join(home, ".local", "share", "ai-collab", "codex-plugin");
  assert.equal(ensureCodexMcpServers(file, pluginDir), "added");
  const text = readFileSync(file, "utf8");
  assert.match(text, /\[mcp_servers\.ai-collab\]\ncommand = "node"\nargs = \["[^"]*codex-plugin\/scripts\/ai-collab-mcp\.mjs", "codex"\]/);
  assert.match(text, /\[mcp_servers\.ai-collab-code\][\s\S]*tool_timeout_sec = 150/);
  assert.equal(ensureCodexMcpServers(file, pluginDir), "kept");
  assert.equal(readFileSync(file, "utf8"), text, "a rerun changes nothing");
});

test("the fragment is replaced in place, other config and other managed fragments survive", (t) => {
  const home = tempDir(t, "aic-codex-cfg-");
  mkdirSync(path.join(home, ".codex"), { recursive: true });
  const file = path.join(home, ".codex", "config.toml");
  writeFileSync(file, '[mcp_servers.pulsar]\ncommand = "node"\n\n# BEGIN OTHER MANAGED FRAGMENT\nkeep = true\n# END OTHER MANAGED FRAGMENT\n');
  const plugin = path.join(home, "p1");
  assert.equal(ensureCodexMcpServers(file, plugin), "added");
  assert.equal(ensureCodexMcpServers(file, path.join(home, "p2")), "updated");
  const text = readFileSync(file, "utf8");
  assert.match(text, /keep = true/);
  assert.match(text, /BEGIN OTHER MANAGED FRAGMENT/);
  assert.match(text, /args = \[.*p2\/scripts\/ai-collab-mcp\.mjs/);
  assert.ok(!text.includes("p1"), "the old fragment is replaced, not stacked");
  assert.equal(text.match(/BEGIN AI-COLLAB MANAGED/g).length, 1);
});

test("setup installs the codex plugin and declares its MCP servers in the home's config.toml", async (t) => {
  const home = tempDir(t, "aic-codex-cfg-");
  const calls = [];
  const out = { write: () => {} };
  const code = await setup(["--no-ui", "--agent", "codex"], {
    env: { HOME: home, PATH: "/bin" }, home, out,
    run: (cmd, args) => { calls.push([cmd, ...args].join(" ")); return { code: 0, stdout: "", stderr: "" }; },
    which: (bin) => (bin === "codex" ? "/bin/codex" : ""),
  });
  assert.equal(code, 0);
  assert.ok(calls.includes("codex plugin add ai-collab@ai-collab"));
  const text = readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
  const share = path.join(home, ".local", "share", "ai-collab", "codex-plugin");
  assert.ok(text.includes(path.join(share, "scripts", "ai-collab-mcp.mjs")), "servers point at the marketplace copy");
});
