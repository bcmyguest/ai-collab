// Token use per harness turn through the runner: every role (host, openshell, plain session) is stamped with its
// pattern run and node, and a compaction outside a turn is recorded as role "compaction".
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { TURN_USAGE } from "../runner/contract.ts";
import { readTurnUsage } from "../lib/turn-usage.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const usage = (role) => ({ type: EventType.CUSTOM, name: TURN_USAGE, value: { key: "m-" + role, role, model: "fake-1", tok: { input: 10, cw5: 0, cw1: 0, cacheRead: 4, output: 5 } } });

// Reports one main-turn usage between RUN_STARTED and RUN_FINISHED, and one compaction usage before the compact step.
function reportingAdapter() {
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "openshell"] } });
  const open = adapter.open;
  adapter.open = (options, context) => open(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.RUN_STARTED) { context.emit(event); return context.emit(usage("main")); }
      if (event.type === EventType.STEP_FINISHED && event.stepName === "compact") context.emit(usage("compaction"));
      context.emit(event);
    },
  });
  return adapter;
}

test("turn usage is stamped with the run and node of host, openshell and plain sessions, and compaction is its own role", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  let runner;
  try {
    gitRepo(ctx.root);
    const adapter = reportingAdapter();
    const instance = makeRunner(ctx, [adapter]);
    runner = instance.runner;
    await runner.boot();
    const file = join(ctx.cfg.stateDir, ctx.cfg.project, "turn-usage.jsonl");
    const records = () => readTurnUsage(file);

    // Plain session: no run, no node.
    await runner.start({ project: "demo", harness: "claude", prompt: "plain", place: "folder" });
    await until(() => records().length >= 1, "plain turn usage");
    const plain = records()[0];
    assert.equal(plain.run, null);
    assert.equal(plain.node, null);
    assert.equal(plain.role, "main");
    assert.equal(plain.model, "fake-1");

    // Host pattern member: run id and node are set although the session is not in a sandbox.
    const host = await runner.start({ project: "demo", harness: "claude", prompt: "host", place: "folder", patternRole: "builder", managed: true }, "run-host");
    await until(() => records().length >= 2, "host turn usage");
    assert.equal(records()[1].run, "run-host");
    assert.equal(records()[1].node, "builder");

    // Compaction outside a turn is recorded with the run and node of its session.
    await runner.compact(host.session);
    await until(() => records().length >= 3, "compaction usage");
    const compaction = records()[2];
    assert.equal(compaction.role, "compaction");
    assert.equal(compaction.run, "run-host");
    assert.equal(compaction.node, "builder");
    assert.equal(compaction.usage.output, 5);

    // Openshell member: the same stamp inside a sandbox.
    await runner.start({ project: "demo", harness: "claude", prompt: "box", place: "openshell", patternRole: "reviewer", managed: true }, "run-box");
    await until(() => records().length >= 4, "openshell turn usage");
    assert.equal(records()[3].run, "run-box");
    assert.equal(records()[3].node, "reviewer");
    await runner.stop();
  } finally {
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
});
