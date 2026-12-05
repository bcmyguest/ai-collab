// The runner moves a pattern role whose turn errored to its fallback, and settles a run whose role sat idle past the limit.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventType } from "@ag-ui/core";
import { loadConfig } from "../lib/config.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

// A fake harness whose every turn ends in RUN_ERROR, as a harness CLI that no longer runs does.
function brokenAdapter(harness) {
  const adapter = createFakeAdapter({ harness, capabilities: { places: ["openshell"] } });
  const open = adapter.open;
  adapter.open = (options, context) => open(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.RUN_FINISHED) event = { type: EventType.RUN_ERROR, message: "agent: command not found", metadata: { temmo: { runId: event.runId } } };
      context.emit(event);
    },
  });
  return adapter;
}

async function withRunner(fn) {
  const fake = await startFakeNtfy();
  const base = setup(fake);
  const env = { ...base.env, TEMMO_PEERS: "cursor,claude,operator,runner" };
  const ctx = { ...base, env, cfg: loadConfig(env, { cwd: base.root }) };
  let runner, control;
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [], patternNudges: 0 }));
    await saveTeamText(ctx.cfg, "duo", `digraph duo {
      pm [agent=cursor, prompt="Plan", fallback=claude];
      pm -> done [on="planned"];
    }`, ctx.env, {});
    const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
    const instance = makeRunner(ctx, [brokenAdapter("cursor"), claude]);
    runner = instance.runner;
    await runner.boot();
    control = await listenControl(runner, runnerSocket(ctx.env));
    await fn({ ctx, runner, claude, durable: instance.durable });
  } finally {
    await control?.close();
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
}

test("a pattern role whose turn errors continues on its fallback inside the same run", async () => {
  await withRunner(async ({ ctx, claude }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    assert.match(started.session, /^cursor#/);
    const run = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.failovers?.length ? r : null; }, "failover");
    assert.equal(run.status, "running");
    assert.deepEqual(run.failovers.map(({ from, to, replaced }) => ({ from, to, replaced })), [{ from: "cursor", to: "claude", replaced: started.session }]);
    assert.match(run.instances.pm[0], /^claude#/);
    assert.ok(claude.calls.some((call) => call.op === "open" && call.options.patternRun === started.id));
    const old = await until(() => listOwned(ctx.cfg).find((record) => record.address === started.session && record.status === "ended"), "the failed session closes");
    assert.equal(old.patternRun, started.id);
  });
});

test("the reaper settles a running run whose live role sat idle past the idle limit and ends its workflow", async () => {
  await withRunner(async ({ ctx, runner, durable }) => {
    const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
    const run = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.failovers?.length ? r : null; }, "failover");
    await until(() => listOwned(ctx.cfg).find((item) => item.address === run.instances.pm[0] && item.status === "idle"), "replacement idle");
    assert.deepEqual(await runner.reapPatternRuns(), []);
    // An idle limit of 0.36 s stands in for hours.
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [], patternNudges: 0, patternIdleHours: 0.0001 }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const acted = await runner.reapPatternRuns();
    assert.equal(acted.length, 1);
    assert.equal(acted[0].action, "fail");
    assert.match(acted[0].reason, /^role pm idle since /);
    assert.equal(runStatus(ctx.cfg, started.id).status, "failed");
    const status = await durable.status(`pattern-${started.id}`);
    assert.notEqual(status.status, "PENDING");
  });
});
