// The runner control route a host-side approval uses to refresh live sandbox policies.
import assert from "node:assert/strict";
import { test } from "node:test";
import { route } from "../runner/control.ts";

const stub = (extra = {}) => ({
  harnesses: () => [], startPattern: () => ({}), advancePattern: () => ({}), schedules: () => ({}),
  scheduleRuns: () => ({}), runSchedule: () => ({}), models: () => ({}), commands: () => ({}),
  deliveries: () => ({}), continueBuilder: () => ({}), list: () => [], start: () => ({}),
  get: () => ({}), close: () => ({}), context: () => ({}), send: () => ({}), closeChild: () => ({}),
  interrupt: () => ({}), compact: () => ({}), setModel: () => ({}), setMode: () => ({}), respond: () => ({}),
  reapplyPolicies: () => ({ refreshed: ["claude", "codex"], failed: [] }), ...extra,
});
const url = new URL("http://x/v1/sandbox/reapply-policies");

test("POST /v1/sandbox/reapply-policies runs the runner refresh", async () => {
  const [status, body] = await route(stub(), "POST", url, {});
  assert.equal(status, 200);
  assert.deepEqual(body.refreshed, ["claude", "codex"]);
});

test("the route only takes POST, and the runner's failure surfaces", async () => {
  await assert.rejects(() => route(stub(), "GET", url, {}), /Not found/);
  await assert.rejects(() => route(stub({ reapplyPolicies: () => { throw new Error("no openshell"); } }), "POST", url, {}), /no openshell/);
});
