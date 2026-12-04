import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLAUDE_NO_SUBAGENT_SETTINGS, CODEX_NO_SUBAGENTS, OPENCODE_NO_SUBAGENT_CONFIG } from "../lib/subagent-guard.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("checked-in .claude/settings.json carries the managed Claude deny", () => {
  const { permissions } = JSON.parse(read(".claude/settings.json"));
  assert.deepEqual(permissions, JSON.parse(CLAUDE_NO_SUBAGENT_SETTINGS).permissions);
});

test("checked-in opencode.json carries the managed OpenCode deny", () => {
  const { permission } = JSON.parse(read("opencode.json"));
  assert.deepEqual(permission, JSON.parse(OPENCODE_NO_SUBAGENT_CONFIG).permission);
});

test("checked-in .codex/config.toml carries the managed Codex switches", () => {
  const values = {};
  let table = "";
  for (const line of read(".codex/config.toml").split("\n")) {
    const header = line.match(/^\[(.+)\]\s*$/);
    if (header) table = header[1];
    const pair = line.match(/^(\w+)\s*=\s*(.+?)\s*$/);
    if (pair) values[`${table}.${pair[1]}`] = JSON.parse(pair[2]);
  }
  assert.deepEqual(values, CODEX_NO_SUBAGENTS);
});
