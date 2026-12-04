// The run summary line counts runs by their row label, live runs first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runSummary } from "../web/lib/run-row.ts";

const done = { status: "done", exitCode: 0, signal: null, timedOut: false };
const failed = { status: "done", exitCode: 125, signal: null, timedOut: false };

test("runSummary puts running first, then done and failed, then the rest", () => {
  assert.equal(runSummary([done, failed, { status: "running" }, done, { status: "running" }, done]), "Running 2 · 3 done · 1 failed");
  assert.equal(runSummary([{ status: "rejected" }, failed, { status: "pending" }]), "1 failed · 1 rejected · 1 expired");
  assert.equal(runSummary([done]), "1 done");
  assert.equal(runSummary([]), "");
});
