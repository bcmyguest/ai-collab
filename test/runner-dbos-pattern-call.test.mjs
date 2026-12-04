// The factory hand-off on the DBOS engine: a session's PATTERN_ADVANCE into a call node must start the child run.
// The advance runs in the session's pattern.advance step and the call node's start in the pattern workflow's enter
// step; both await another workflow's result, which DBOS refused inside a step. One engine per file (DBOS is a singleton).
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

test("dbos: a session's hand-off into a call node starts the child run and the child's end finishes the parent", { skip: pgUp ? false : "no Postgres on 127.0.0.1:5432", timeout: 180_000 }, async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const errors = [];
  // Each role hands off by printing PATTERN_ADVANCE when its prompt arrives, like a PM ending its turn.
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const openClaude = claude.open;
  claude.open = (options, context) => openClaude(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "lead"')) {
        event = { ...event, delta: 'Planned.\nPATTERN_ADVANCE {"event":"go","note":"part A"}' };
      } else if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes('role "worker"')) {
        event = { ...event, delta: 'Built.\nPATTERN_ADVANCE {"event":"finished","note":"built"}' };
      }
      if (event.type === EventType.CUSTOM && typeof event.value === "string" && event.value.startsWith("handoff rejected")) errors.push(event.value);
      context.emit(event);
    },
  });
  const durable = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(), applicationVersion: `ai-collab-call-${Date.now()}` });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", claude]]), durable, env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0 });
  await runner.boot();
  const control = await listenControl(runner, runnerSocket(ctx.env));
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "ai-collab"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "ai-collab", "defaults.json"), JSON.stringify({ fallbacks: [] }));
    await saveTeamText(ctx.cfg, "child", `digraph child {
      worker [agent=claude, prompt="Build it"];
      worker -> done [on="finished"];
    }`, ctx.env, {});
    await saveTeamText(ctx.cfg, "parent", `digraph parent {
      lead [agent=claude, prompt="Plan"];
      build [pattern=child, prompt="Build the planned part"];
      lead -> build [on="go"];
      build -> lead [on="failed"];
      build -> done [on="done", required=true];
    }`, ctx.env, {});
    const started = await startRun(ctx.cfg, "parent", "Ship the thing", ctx.env);
    assert.equal(started.status, "running");
    const parent = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.instances?.build?.[0] || r.status !== "running" ? r : null; }, "child started");
    assert.equal(parent.status, "running", JSON.stringify(parent.handoffs));
    assert.ok(parent.instances.build[0], JSON.stringify(parent.instances));
    const childId = parent.instances.build[0].replace(/^run:/, "");
    assert.equal(runStatus(ctx.cfg, childId).pattern, "child");
    const done = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "parent finished", 60_000);
    assert.equal(done.status, "done");
    assert.equal(done.handoffs.at(-1).on, "done");
    assert.deepEqual(errors, []);
  } finally {
    await control.close();
    await runner.stop().catch(() => {});
    await fake.close();
  }
});
