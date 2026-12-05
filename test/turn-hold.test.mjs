// The runner's turn hold: the gate a deploy drain closes so no new turn starts while running turns finish.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TURN_HOLD_MAX_MS, createTurnHold } from "../lib/turn-hold.ts";
import { route } from "../runner/control.ts";

test("admit waits while a hold is on and goes once it is released", async () => {
  const gate = createTurnHold({ pollMs: 5 });
  await gate.admit();
  gate.hold(60_000);
  let admitted = false;
  const waiting = gate.admit().then(() => { admitted = true; });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(admitted, false);
  gate.release();
  await waiting;
  assert.equal(admitted, true);
});

test("a hold lapses at its lease, so a dead deploy cannot hold turns forever", async () => {
  let now = 1000;
  const gate = createTurnHold({ now: () => now, pollMs: 5 });
  assert.deepEqual(gate.hold(500), { holding: true, since: 1000, until: 1500 });
  now = 1400;
  // A renewal keeps the first since.
  assert.deepEqual(gate.hold(500), { holding: true, since: 1000, until: 1900 });
  now = 1900;
  assert.deepEqual(gate.state(), { holding: false });
  await gate.admit();
  assert.equal(gate.hold(10 * TURN_HOLD_MAX_MS).until, 1900 + TURN_HOLD_MAX_MS);
});

test("admit rejects when the runner stops", async () => {
  const gate = createTurnHold({ pollMs: 5 });
  gate.hold(60_000);
  const stop = new AbortController();
  const waiting = gate.admit(stop.signal);
  stop.abort();
  await assert.rejects(waiting, { name: "AbortError" });
});

test("the control socket holds, reports and releases turns", async () => {
  const gate = createTurnHold();
  const runner = { holdTurns: (ms) => gate.hold(ms), releaseTurns: () => gate.release(), turnHold: () => gate.state() };
  const url = new URL("http://x/v1/turn-hold");
  const [status, held] = await route(runner, "POST", url, { ttlMs: 60_000 });
  assert.equal(status, 200);
  assert.equal(held.holding, true);
  assert.equal((await route(runner, "GET", url, {}))[1].holding, true);
  assert.deepEqual((await route(runner, "DELETE", url, {}))[1], { holding: false });
  await assert.rejects(() => route(runner, "POST", url, { ttlMs: "soon" }), /ttlMs/);
});
