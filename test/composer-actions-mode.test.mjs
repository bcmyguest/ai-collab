// The Actions menu's /mode lists the approval card's modes: runner modes only, full-access only in OpenShell.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composerActions } from "../web/lib/composer-actions.js";
import { cardModes } from "../web/lib/approval-mode.js";

const modeOf = (harness, data) => composerActions(harness, data).find((entry) => entry.name === "mode");

test("Actions /mode lists runner modes without Claude's names or host full-access", () => {
  assert.deepEqual(modeOf("claude").values.map((v) => v.command), ["/mode supervised", "/mode accept-edits", "/mode auto"]);
  assert.deepEqual(modeOf("pi").values.map((v) => v.value), ["supervised", "accept-edits"]);
});

test("Actions /mode matches the card's menu for the session's mode and place", () => {
  for (const mode of [{ current: "full-access", place: "openshell" }, { current: "full-access", place: "folder" }, { current: "auto", place: "folder" }]) {
    assert.deepEqual(modeOf("codex", { mode }).values.map((v) => v.value), cardModes("codex", mode).map((m) => m.value), JSON.stringify(mode));
  }
  assert.deepEqual(modeOf("claude", { mode: { current: "full-access", place: "openshell" } }).values.map((v) => v.value), ["full-access"]);
  assert.equal(modeOf("cursor").values, undefined, "Cursor's /mode is unsupported");
});

test("Actions /mode carries the session's current mode and marks its item", () => {
  const entry = modeOf("claude", { mode: { current: "auto", place: "folder" } });
  assert.equal(entry.current, "auto");
  assert.deepEqual(entry.values.map((v) => Boolean(v.current)), [false, false, true]);
  assert.equal(modeOf("claude").current, undefined, "no mode known: nothing to show");
  assert.ok(!modeOf("claude").values.some((v) => v.current));
});
