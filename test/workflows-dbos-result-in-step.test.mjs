// A step that waits on another workflow's result: the runner's pattern steps do this when a handoff starts a
// call node's child run (waitForPattern and startCall await durable.result). DBOS refuses retrieveWorkflow inside
// a step, which rejected every factory PM hand-off. Skips when Postgres is down.
import assert from "node:assert/strict";
import test from "node:test";
import { openWorkflows } from "../lib/workflows.ts";
import { pgUrl } from "../lib/postgres.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";

const pgUp = await dbosTestDb();
const opts = { engine: "dbos", pgUrl: pgUp ? pgUrl() : "", applicationVersion: `aic-result-in-step-${Date.now()}` };

test("result() of another workflow works from inside a step", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432" }, async () => {
  const wf = await openWorkflows(opts);
  const stamp = Date.now();
  wf.register("t.child", async (ctx) => await ctx.recv("inbox"));
  wf.register("t.fail", async (ctx) => { await ctx.recv("inbox"); throw new Error("child broke"); });
  wf.register("t.parent", async (ctx, input) => await ctx.step("wait", async () => {
    try { return { ok: await wf.result(String(input.child)) }; } catch (error) { return { error: error.message }; }
  }));
  try {
    const child = `child-${stamp}`;
    assert.equal(await wf.startWorkflowOnce("t.child", child, {}), true);
    const parent = wf.startWorkflow("t.parent", `parent-${stamp}`, { child });
    await new Promise((r) => setTimeout(r, 300));
    await wf.send(child, "inbox", { status: "done" });
    assert.deepEqual(await parent, { ok: { status: "done" } });
    // The wait records nothing of its own in the parent: its step's marker and result are the only rows.
    assert.deepEqual((await wf.steps(`parent-${stamp}`)).map((s) => s.name), ["wait!started", "wait"]);

    const failing = `fail-${stamp}`;
    assert.equal(await wf.startWorkflowOnce("t.fail", failing, {}), true);
    const parent2 = wf.startWorkflow("t.parent", `parent2-${stamp}`, { child: failing });
    await wf.send(failing, "inbox", "go");
    assert.deepEqual(await parent2, { error: "child broke" });
  } finally {
    await wf.close();
  }
});
