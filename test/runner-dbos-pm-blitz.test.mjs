// The factory PM hand-off on the DBOS engine. A PM turn ending in "backlog ready" fans out to a broadcast lane role, a
// "blitz due" starts a child run (a call node), and each hand-off moves the run off pm. The advance runs in the PM
// session's pattern.advance step, so the target run's result is read outside that step; DBOS refused it inside
// ("Invalid call to retrieveWorkflow inside a transaction or step"). One engine per file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { EventType } from "@ag-ui/core";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { setup } from "./helpers/runner-ctx.mjs";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createRunner } from "../runner/runner.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { openWorkflows } from "../lib/workflows.ts";
import { pgUrl } from "../lib/postgres.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";

const pgUp = await dbosTestDb();

async function until(check, what, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

// Runs the factory-shaped team on the DBOS engine. pmEvents gives the event each successive pm turn ends with.
async function runFactory(pmEvents, { child = false } = {}) {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const errors = [];
  const turns = { pm: 0 };
  // Each role hands off by printing PATTERN_ADVANCE when its prompt arrives, like the factory PM, its lanes and a child run.
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const openClaude = claude.open;
  claude.open = (options, context) => openClaude(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "pm"')) {
        turns.pm += 1;
        const on = pmEvents[Math.min(turns.pm, pmEvents.length) - 1];
        event = { ...event, delta: `Turn ${turns.pm}.\nPATTERN_ADVANCE {"event":"${on}","note":"turn ${turns.pm}"}` };
      } else if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "lane"')) {
        event = { ...event, delta: 'Lane idle.\nPATTERN_ADVANCE {"event":"round over","note":"nothing to claim"}' };
      } else if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "worker"')) {
        event = { ...event, delta: 'Cleaned.\nPATTERN_ADVANCE {"event":"finished","note":"cleaned"}' };
      }
      if (event.type === EventType.CUSTOM && typeof event.value === "string" && event.value.startsWith("handoff rejected")) errors.push(event.value);
      context.emit(event);
    },
  });
  const durable = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), applicationVersion: `temmo-pm-handoff-${Date.now()}` });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", claude]]), durable, env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0 });
  await runner.boot();
  const control = await listenControl(runner, runnerSocket(ctx.env));
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [] }));
    await saveTeamText(ctx.cfg, "child", `digraph child {
      worker [agent=claude, prompt="Clean up"];
      worker -> done [on="finished"];
    }`, ctx.env, {});
    await saveTeamText(ctx.cfg, "factory-pm", `digraph "factory-pm" {
      pm [agent=claude, prompt="Groom the backlog"];
      lane [agent=claude, count=2, prompt="Build a task"];
      cleanup [pattern=child, prompt="Clean up the code"];
      pm -> lane [on="backlog ready", kind="broadcast", required=true];
      lane -> pm [on="round over", kind="fan-in", required=true];
      pm -> cleanup [on="blitz due", kind="pair", required=false];
      cleanup -> pm [on="done", kind="pair", required=false];
      pm -> done [on="stop", kind="pair", required=true];
    }`, ctx.env, {});
    const started = await startRun(ctx.cfg, "factory-pm", "Run the factory", ctx.env);
    assert.equal(started.status, "running");
    // A finished run keeps its last active role, so the role is read while the run is still going: once the first hand-off is recorded.
    const handed = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.handoffs?.length ? r : null; }, "first hand-off");
    const activeAfterFirst = handed.active;
    const done = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "factory run finished", 120_000);
    assert.equal(done.status, "done", JSON.stringify(done.handoffs));
    assert.deepEqual(errors, []);
    // The rejection is published as activity on the bus, not emitted to the adapter; the fake bus keeps every publish.
    const rejected = JSON.stringify(fake.state.publishes).match(/handoff rejected[^"\\]*/g) ?? [];
    assert.deepEqual(rejected, []);
    return { done, ctx, started, activeAfterFirst };
  } finally {
    await control.close();
    await runner.stop().catch(() => {});
    await fake.close();
  }
}

test("dbos: blitz due starts the child run, and the run is no longer active on pm after the hand-off", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 180_000 }, async () => {
  const { done, ctx, activeAfterFirst } = await runFactory(["backlog ready", "blitz due", "stop"]);
  assert.notEqual(activeAfterFirst, "pm");
  const blitz = done.handoffs.find((h) => h.on === "blitz due");
  assert.equal(blitz.to, "cleanup");
  assert.ok(done.instances?.cleanup?.[0], JSON.stringify(done.instances));
  assert.equal(runStatus(ctx.cfg, done.instances.cleanup[0].replace(/^run:/, "")).pattern, "child");
  assert.equal(done.handoffs.at(-1).on, "stop");
});
