import assert from "node:assert/strict";
import { test } from "node:test";
import { composerActions } from "../web/lib/composer-actions.js";
import { COMMANDS } from "../web/lib/slash-commands.js";
import { RUNNER_PERMISSION_MODES } from "../web/lib/permission-modes.js";

const byName = (list, name) => list.find(entry => entry.name === name);

test("every known command has an entry, with the harness's support and reason", () => {
  const list = composerActions("claude");
  assert.deepEqual(list.map(entry => entry.name), COMMANDS.map(command => command.name));
  for (const entry of list) assert.ok(entry.status && entry.reason, entry.name);
});

test("a command without arguments runs as typed; an unsupported one carries no command", () => {
  const list = composerActions("claude");
  assert.equal(byName(list, "compact").command, "/compact");
  const clear = byName(list, "clear");
  assert.equal(clear.status, "unsupported");
  assert.equal(clear.command, undefined);
  assert.equal(clear.values, undefined);
});

test("/mode offers each runner mode the host allows as an item that runs the full command", () => {
  const mode = byName(composerActions("codex"), "mode");
  const hostModes = RUNNER_PERMISSION_MODES.codex.filter(value => value !== "full-access");
  assert.deepEqual(mode.values.map(value => value.value), hostModes);
  assert.deepEqual(mode.values.map(value => value.command), hostModes.map(value => "/mode " + value));
});

test("/team-permission nests the modes under each team", () => {
  const entry = byName(composerActions("claude", { teams: [{ name: "product", description: "PM and dev" }] }), "team-permission");
  assert.equal(entry.values.length, 1);
  assert.equal(entry.values[0].value, "product");
  assert.equal(entry.values[0].values[0].command, "/team-permission product " + entry.values[0].values[0].value);
});

test("/model lists the composer's models; Cursor supports only model, team-permission and afk", () => {
  const model = byName(composerActions("opencode", { models: ["anthropic/claude-sonnet"] }), "model");
  assert.deepEqual(model.values, [{ value: "anthropic/claude-sonnet", summary: "", command: "/model anthropic/claude-sonnet" }]);
  const cursor = composerActions("cursor");
  assert.deepEqual(cursor.filter(entry => entry.status !== "unsupported").map(entry => entry.name), ["model", "team-permission", "afk"]);
});

test("/afk offers on, quiet and off as full commands", () => {
  assert.deepEqual(byName(composerActions("claude"), "afk").values.map(value => value.command), ["/afk on", "/afk quiet", "/afk off"]);
});
