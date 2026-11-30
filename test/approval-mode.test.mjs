import assert from "node:assert/strict";
import { test } from "node:test";
import { ALLOW_AND_AUTO_LABEL, cardModes, modeCommand, offersAllowAndAuto } from "../web/lib/approval-mode.js";
import { PERMISSION_MODES, PERMISSION_TABLE } from "../runner/contract.ts";

const values = list => list.map(mode => mode.value);

test("a host session's card offers the harness's modes without full-access", () => {
  assert.deepEqual(values(cardModes("claude", { current: "supervised" })), ["supervised", "accept-edits", "auto"]);
  assert.deepEqual(values(cardModes("codex", { current: "auto" })), ["supervised", "accept-edits", "auto"]);
  assert.deepEqual(values(cardModes("opencode", { current: "supervised" })), ["supervised", "accept-edits"]);
});

test("an OpenShell session's card offers only full-access, the one mode the runner allows there", () => {
  assert.deepEqual(values(cardModes("claude", { current: "full-access", place: "openshell" })), ["full-access"]);
});

test("a host session already at full-access keeps it listed as the current mode", () => {
  assert.deepEqual(values(cardModes("claude", { current: "full-access" })), ["supervised", "accept-edits", "auto", "full-access"]);
});

test("Cursor cannot change its mode while open, so its card offers none", () => {
  assert.deepEqual(cardModes("cursor", { current: "supervised" }), []);
  assert.deepEqual(cardModes("other", { current: "supervised" }), []);
});

test("every offered mode is a runner mode the harness's permission table has, with a summary", () => {
  for (const harness of ["claude", "codex", "opencode"]) {
    for (const mode of cardModes(harness, { current: "supervised" })) {
      assert.ok(PERMISSION_MODES.includes(mode.value) && Object.hasOwn(PERMISSION_TABLE[harness], mode.value), harness + " " + mode.value);
      assert.ok(mode.summary, mode.value);
    }
  }
});

test("Allow and switch to auto is offered only while auto is offered and not current", () => {
  assert.equal(offersAllowAndAuto(cardModes("claude", { current: "supervised" }), "supervised"), true);
  assert.equal(offersAllowAndAuto(cardModes("claude", { current: "auto" }), "auto"), false);
  assert.equal(offersAllowAndAuto(cardModes("opencode", { current: "supervised" }), "supervised"), false);
  assert.match(ALLOW_AND_AUTO_LABEL, /auto/);
  assert.equal(modeCommand("auto"), "/mode auto");
});
