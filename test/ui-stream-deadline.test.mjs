// A UI stream wait whose state never arrives must fail in seconds with a clear message, not hang the suite.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { firstUpdate, stateWhere } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";
const MS = 250;

async function uiFor(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ui = createUi({ projects: [loadConfig(peerEnv(fake, { peer: "operator" }))] });
  t.after(() => ui.close());
  return ui;
}

// Each test caps its own wall time: with the helpers' deadline removed these would hang instead of failing.
test("stateWhere rejects with a clear error when no state ever passes the check", { timeout: 5_000 }, async (t) => {
  const ui = await uiFor(t);
  const started = Date.now();
  await assert.rejects(
    () => stateWhere(ui, "view=home", () => false, undefined, MS),
    err => {
      assert.match(err.message, new RegExp(`timed out after ${MS}ms waiting for a state matching "view=home"`));
      assert.match(err.message, /last state: (none|\{)/);
      return true;
    },
  );
  assert.ok(Date.now() - started < 4_000, "the deadline fires instead of hanging");
});

test("firstUpdate rejects with a clear error when the event never arrives", { timeout: 5_000 }, async (t) => {
  const ui = await uiFor(t);
  const response = ui.events(new Request(`${base}/api/events?view=home`));
  await assert.rejects(
    () => firstUpdate(response, "never", undefined, MS),
    err => {
      assert.match(err.message, new RegExp(`timed out after ${MS}ms waiting for event "never"`));
      assert.match(err.message, /last event: (none|state )/);
      return true;
    },
  );
});
