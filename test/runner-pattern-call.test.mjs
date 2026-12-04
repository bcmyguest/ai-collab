// A call node starts its pattern as a child run, and the child's end advances the parent on "done" or "failed".
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../lib/config.ts";
import { advanceRun, listRuns, runStatus, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

async function withRunner(fn) {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  let runner, control;
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "ai-collab"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "ai-collab", "defaults.json"), JSON.stringify({ fallbacks: [] }));
    await saveTeamText(ctx.cfg, "child", `digraph child {
      worker [agent=claude, prompt="Build it"];
      worker -> done [on="finished"];
      worker -> done [on="gave up"];
    }`, ctx.env, {});
    await saveTeamText(ctx.cfg, "parent", `digraph parent {
      lead [agent=claude, prompt="Plan"];
      build [pattern=child, prompt="Build the planned part"];
      lead -> build [on="go"];
      build -> lead [on="failed"];
      build -> done [on="done", required=true];
    }`, ctx.env, {});
    const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
    const instance = makeRunner(ctx, [claude]);
    runner = instance.runner;
    await runner.boot();
    control = await listenControl(runner, runnerSocket(ctx.env));
    await fn({ ctx, runner, cfg: loadConfig(ctx.env, { cwd: ctx.root }) });
  } finally {
    await control?.close();
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
}

test("a call node runs its pattern as a child run and the child's done advances the parent to done", async () => {
  await withRunner(async ({ ctx, cfg }) => {
    const started = await startRun(cfg, "parent", "Ship the thing", ctx.env);
    await advanceRun(cfg, started.id, "go", { caller: started.session, env: ctx.env, note: "part A" });
    const parent = await until(() => { const r = runStatus(cfg, started.id); return r.instances?.build?.[0] ? r : null; }, "child started");
    const childId = parent.instances.build[0].replace(/^run:/, "");
    const child = runStatus(cfg, childId);
    assert.equal(child.pattern, "child");
    assert.deepEqual(child.parent, { run: started.id, role: "build", index: 0 });
    assert.match(child.task, /Build the planned part/);
    assert.match(child.task, /Parent task: Ship the thing/);
    assert.match(child.task, /part A/);
    await advanceRun(cfg, childId, "finished", { caller: child.sessions.worker, env: ctx.env });
    const done = await until(() => { const r = runStatus(cfg, started.id); return r.status === "done" ? r : null; }, "parent done");
    assert.equal(done.handoffs.at(-1).on, "done");
  });
});

test("a failed child advances the parent on failed, and the reaper reports it if the runner missed the end", async () => {
  await withRunner(async ({ ctx, cfg, runner }) => {
    const started = await startRun(cfg, "parent", "Ship the thing", ctx.env);
    await advanceRun(cfg, started.id, "go", { caller: started.session, env: ctx.env });
    const parent = await until(() => { const r = runStatus(cfg, started.id); return r.instances?.build?.[0] ? r : null; }, "child started");
    const childId = parent.instances.build[0].replace(/^run:/, "");
    const { settleRun } = await import("../lib/pattern-runs.ts");
    await settleRun(cfg, childId, "worker gone");
    const acted = await runner.reapPatternRuns();
    assert.ok(acted.some((item) => item.action === "call" && item.event === "failed"), JSON.stringify(acted));
    const back = runStatus(cfg, started.id);
    assert.equal(back.status, "running");
    assert.equal(back.handoffs.at(-1).on, "failed");
    assert.deepEqual(back.live, [{ role: "lead", index: 0 }]);
    assert.equal(listRuns(cfg).length, 2);
  });
});
