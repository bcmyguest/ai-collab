import assert from "node:assert/strict";
import test from "node:test";
import { openWorkflows } from "../lib/workflows.ts";
import { pgUrl } from "../lib/postgres.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";

const pgUp = await dbosTestDb();

test("dbos schedules: a boot inside a tick's period that already ran records no SKIPPED twin for it", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 120_000 }, async () => {
  const everyMs = 60_000;
  const grid = Math.ceil(Date.now() / everyMs) * everyMs;
  let clock = grid;
  const wf = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), now: () => clock, applicationVersion: `aic-reboot-${Date.now()}` });
  wf.scheduled("reboot", { everyMs }, async () => "ran");
  try {
    await wf.prune(["scheduled:reboot"], Date.now() + everyMs * 2);
    const id = `reboot@${new Date(grid).toISOString()}`;
    // The tick ran before the restart.
    assert.equal(await wf.startWorkflowOnce("scheduled:reboot", id, { scheduledTime: grid, actualTime: grid }), true);
    assert.equal(await wf.result(id), "ran");

    clock = grid + 5_000;
    await wf.startSchedules();
    const runs = (await wf.scheduleRuns("reboot")).filter((r) => r.id === id);
    assert.deepEqual(runs.map((r) => r.status), ["SUCCESS"], JSON.stringify(runs));
  } finally {
    await wf.close();
  }
});
