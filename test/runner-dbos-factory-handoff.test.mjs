// The factory PM hand-off on the DBOS engine (task factory-pm-hand-off-fails-retrieveworkfl): the PM's PATTERN_ADVANCE
// runs in its session's pattern.advance step, and a call node's start waits on the child run from inside a step.
// One engine per file (DBOS is a singleton).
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

// The factory's PM is an agent role whose hand-offs go to a call node (blitz due) and to an agent role (backlog ready).
test("dbos: a factory PM hand-off starts the blitz child, then the lanes, and leaves pm inactive each time", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 180_000 }, async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const rejected = [];
  const pmTurns = ["blitz due", "backlog ready", "stop"];
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const openClaude = claude.open;
  claude.open = (options, context) => openClaude(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "pm"')) {
        event = { ...event, delta: `Groomed.\nPATTERN_ADVANCE {"event":"${pmTurns.shift()}"}` };
      } else if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "lane"')) {
        event = { ...event, delta: 'Nothing ready.\nPATTERN_ADVANCE {"event":"round over"}' };
      } else if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "sweeper"')) {
        event = { ...event, delta: 'Swept.\nPATTERN_ADVANCE {"event":"finished"}' };
      }
      if (event.type === EventType.CUSTOM && typeof event.value === "string" && /handoff rejected|Invalid call/.test(event.value)) rejected.push(event.value);
      context.emit(event);
    },
  });
  const durable = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), applicationVersion: `temmo-factory-${Date.now()}` });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", claude]]), durable, env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0 });
  await runner.boot();
  const control = await listenControl(runner, runnerSocket(ctx.env));
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [] }));
    await saveTeamText(ctx.cfg, "sweep", `digraph sweep {
      sweeper [agent=claude, prompt="Clean up"];
      sweeper -> done [on="finished"];
    }`, ctx.env, {});
    await saveTeamText(ctx.cfg, "mini-factory", `digraph "mini-factory" {
      pm [agent=claude, prompt="Groom the backlog"];
      lane [agent=claude, prompt="Build ready tasks"];
      blitz [pattern=sweep, prompt="Cleanup blitz"];
      pm -> blitz [on="blitz due", kind="pair", required=false];
      blitz -> pm [on="done", kind="pair", required=false];
      blitz -> pm [on="failed", kind="pair", required=false];
      pm -> lane [on="backlog ready", kind="broadcast", required=true];
      lane -> pm [on="round over", kind="fan-in", required=true];
      pm -> done [on="stop", kind="pair", required=true];
    }`, ctx.env, {});
    const started = await startRun(ctx.cfg, "mini-factory", "Run the factory", ctx.env);
    assert.equal(started.status, "running");
    assert.equal(started.active, "pm");

    const blitzing = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.instances?.blitz?.[0] || r.status !== "running" ? r : null; }, "blitz child started");
    assert.equal(blitzing.status, "running", JSON.stringify(blitzing.handoffs));
    assert.equal(blitzing.active, "blitz");
    assert.equal(runStatus(ctx.cfg, blitzing.instances.blitz[0].replace(/^run:/, "")).pattern, "sweep");

    const laning = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.handoffs?.some((h) => h.on === "backlog ready") || r.status !== "running" ? r : null; }, "pm handed off to the lanes");
    assert.notEqual(laning.status, "failed", JSON.stringify(laning.handoffs));

    const done = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "factory finished", 60_000);
    assert.equal(done.status, "done", done.error);
    assert.deepEqual(done.handoffs.map((h) => h.on), ["blitz due", "done", "backlog ready", "round over", "stop"]);
    assert.deepEqual(rejected, []);
  } finally {
    await control.close();
    await runner.stop().catch(() => {});
    await fake.close();
  }
});
