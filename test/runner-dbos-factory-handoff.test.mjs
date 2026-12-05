// The factory hand-off on the DBOS engine, shaped like the factory team: a PM's "backlog ready" broadcast to a counted
// lane role, a "blitz due" hand-off into a call node, and the PM left after each hand-off. One engine per file (DBOS is a singleton).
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

async function until(check, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("dbos: a PM's backlog-ready broadcast and blitz-due call hand off with no invalid DBOS call", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 300_000 }, async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const errors = [];
  const logs = [];
  // Each role hands off by printing PATTERN_ADVANCE when its brief arrives. The PM's turns follow the factory's order.
  const pmEvents = ["backlog ready", "blitz due", "stop"];
  let laneTurn = 0;
  let pmTurn = 0;
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const openClaude = claude.open;
  claude.open = (options, context) => openClaude(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "pm"')) {
        const on = pmEvents[Math.min(pmTurn, pmEvents.length - 1)];
        pmTurn += 1;
        event = { ...event, delta: `Planned.\nPATTERN_ADVANCE {"event":"${on}","note":"turn ${pmTurn}"}` };
      } else if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "lane"')) {
        const on = laneTurn++ === 0 ? "claimed" : "round over";
        event = { ...event, delta: `Lane done.\nPATTERN_ADVANCE {"event":"${on}","note":"lane"}` };
      } else if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "worker"')) {
        event = { ...event, delta: 'Built.\nPATTERN_ADVANCE {"event":"finished","note":"built"}' };
      }
      if (event.type === EventType.CUSTOM && typeof event.value === "string" && event.value.startsWith("handoff rejected")) errors.push(event.value);
      context.emit(event);
    },
  });
  const durable = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), applicationVersion: `temmo-factory-handoff-${Date.now()}` });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", claude]]), durable, env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0, log: (line) => logs.push(String(line)) });
  await runner.boot();
  const control = await listenControl(runner, runnerSocket(ctx.env));
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks: [] }));
    await saveTeamText(ctx.cfg, "child", `digraph child {
      worker [agent=claude, prompt="Build it"];
      worker -> done [on="finished"];
    }`, ctx.env, {});
    await saveTeamText(ctx.cfg, "factory", `digraph factory {
      pm [agent=claude, prompt="Plan"];
      lane [agent=claude, count=2, prompt="Lane"];
      blitz [pattern=child, prompt="Blitz"];
      feature [pattern=child, count=2, prompt="Feature"];
      lane -> feature [on="claimed", kind="pair", required=false];
      feature -> lane [on="done", kind="pair", required=false];
      feature -> lane [on="failed", kind="pair", required=false];
      pm -> lane [on="backlog ready", kind="broadcast", required=true];
      lane -> pm [on="round over", kind="fan-in", required=true];
      pm -> blitz [on="blitz due", kind="pair", required=false];
      blitz -> pm [on="done", kind="pair", required=false];
      blitz -> pm [on="failed", kind="pair", required=false];
      pm -> done [on="stop", kind="pair", required=true];
    }`, ctx.env, {});
    const started = await startRun(ctx.cfg, "factory", "Groom and build", ctx.env);
    assert.equal(started.status, "running");
    // (2) The PM's backlog-ready hand-off advances to the lane role.
    const lanes = await until(() => { const r = runStatus(ctx.cfg, started.id); return (r.instances?.lane?.length ?? 0) >= 2 || r.status !== "running" ? r : null; }, "lane instances started");
    assert.equal(lanes.status, "running", JSON.stringify(lanes.handoffs));
    // (4) Once the PM hands off to the lanes, the PM is no longer the active role.
    assert.notEqual(lanes.active, "pm", JSON.stringify(lanes.handoffs));
    // The lane's claim starts its feature call node, from inside the lane's advance.
    const featured = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.instances?.feature?.[0] || r.status !== "running" ? r : null; }, "feature child started");
    assert.equal(featured.status, "running", JSON.stringify(featured.handoffs));
    assert.ok(featured.instances.feature[0], JSON.stringify(featured.instances));
    // (3) The due blitz still starts its child run.
    const blitzed = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.instances?.blitz?.[0] || r.status !== "running" ? r : null; }, "blitz child started");
    assert.equal(blitzed.status, "running", JSON.stringify(blitzed.handoffs));
    assert.ok(blitzed.instances.blitz[0], JSON.stringify(blitzed.instances));
    assert.equal(runStatus(ctx.cfg, blitzed.instances.blitz[0].replace(/^run:/, "")).pattern, "child");
    // (4) The PM is no longer active once it has handed off.
    const done = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "factory finished", 120_000);
    assert.equal(done.status, "done", JSON.stringify(done.handoffs));
    assert.deepEqual(errors, []);
    const invalid = logs.filter((line) => /Invalid call/.test(line));
    assert.deepEqual(invalid, []);
    for (const run of [done, runStatus(ctx.cfg, featured.instances.feature[0].replace(/^run:/, ""))]) assert.doesNotMatch(JSON.stringify(run), /Invalid call/);
  } finally {
    await control.close();
    await runner.stop().catch(() => {});
    await fake.close();
  }
});
