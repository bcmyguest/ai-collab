import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";
import { cursorPluginDest, refreshCursorPlugin } from "../lib/install-cursor.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

// setup copies the plugin into ~/.cursor/plugins/local/ai-collab; deploys refreshed only the Claude and Codex
// copies, so every Cursor session kept running the hooks and MCP tools of its last setup (0.11.0 against 0.13.0).
test("a deploy refresh re-copies an installed Cursor plugin and keeps hooks.json pointing at it", (t) => {
  const home = tempDir(t, "cursor-refresh-");
  const dest = cursorPluginDest(home);
  mkdirSync(join(dest, "scripts"), { recursive: true });
  writeFileSync(join(dest, "package.json"), JSON.stringify({ name: "ai-collab", version: "0.11.0" }));
  writeFileSync(join(dest, "scripts", "stale.mjs"), "old");
  const foreign = { command: "/usr/local/bin/other-hook" };
  writeFileSync(join(home, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { stop: [foreign] } }));

  assert.equal(refreshCursorPlugin(ROOT, home), true);
  assert.equal(JSON.parse(readFileSync(join(dest, "package.json"), "utf8")).version, VERSION);
  assert.ok(existsSync(join(dest, ".cursor-plugin", "plugin.json")));
  assert.equal(existsSync(join(dest, "scripts", "stale.mjs")), false);
  assert.equal(existsSync(join(dest, "hooks")), false, "Cursor would also run the Claude hooks in hooks/");
  const hooks = JSON.parse(readFileSync(join(home, ".cursor", "hooks.json"), "utf8")).hooks;
  assert.deepEqual(hooks.stop[0], foreign);
  assert.ok(Object.values(hooks).flat().some((h) => h.command?.includes(`${dest}/scripts/ai-collab-hook`)));
});

test("a symlinked or missing Cursor plugin is left alone", (t) => {
  const home = tempDir(t, "cursor-refresh-");
  assert.equal(refreshCursorPlugin(ROOT, home), false);
  mkdirSync(join(home, ".cursor", "plugins", "local"), { recursive: true });
  symlinkSync(ROOT, cursorPluginDest(home), "dir");
  assert.equal(refreshCursorPlugin(ROOT, home), false);
  assert.equal(existsSync(join(home, ".cursor", "hooks.json")), false);
});
