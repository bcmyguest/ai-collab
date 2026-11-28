// Trace validation for spec/tla/SpawnCap.tla: the runner logs each spawn action with liveChildren after it
// (createRunner spawnTrace), and TLC checks the log is a behaviour of the spec (tools/tlc.mjs --trace).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { SPAWN_MAX_CHILDREN } from "../lib/spawn.ts";
import { adaptSqlite } from "../lib/workflows.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const TLC = fileURLToPath(new URL("../tools/tlc.mjs", import.meta.url));

function setup(t, fake) {
  const home = tempDir(fileEnd, "ai-collab-spawn-trace-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_URL: fake.url,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "codex,claude,operator,runner",
    AI_COLLAB_STATE_DIR: path.join(home, "state"), AI_COLLAB_OPENSHELL_BIN: FAKE_OPENSHELL, AI_COLLAB_TIMEOUT_MS: "2000",
  };
  return { home, env, cfg: loadConfig(env, { cwd: root }), db: path.join(home, "state", "runner.db") };
}

// The sqlite engine with a hold before or after a spawn's claim step.
function gatedEngine(file, hold) {
  const base = adaptSqlite(openDurable(file));
  const gate = (wf, input) => {
    const gated = Object.create(wf);
    gated.step = async (name, body, opts) => {
      if (name === "claim") await hold("before", input);
      const out = await wf.step(name, body, opts);
      if (name === "claim") await hold("after", input);
      return out;
    };
    return gated;
  };
  return { ...base, register: (name, fn) => base.register(name, name === "session" ? (wf, input) => fn(gate(wf, input), input) : fn) };
}

async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// Starts a runner whose "late child" spawn holds at `where` of its claim step until release().
async function scenario(t, where) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(t, fake);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let reached;
  const atHold = new Promise((resolve) => { reached = resolve; });
  const durable = gatedEngine(ctx.db, async (at, input) => { if (at === where && input.prompt.includes("late child")) { reached(); await held; } });
  const events = [];
  const adapter = createFakeAdapter({ harness: "codex", capabilities: { places: ["folder", "worktree", "openshell"], openshellStarts: true } });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable, env: ctx.env, startGapMs: 0, watch: false, startTimeoutMs: 1000, spawnTrace: (e) => events.push(e) });
  await runner.boot();
  t.after(() => { release(); return runner.stop(); });
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const spawn = (prompt) => runner.start({ project: "demo", harness: "codex", prompt, place: "folder", managed: true, parent, spawn: true, system: false });
  return { ctx, runner, events, release, atHold, spawn, status: (prompt) => spawn(prompt).then((r) => r.status, (e) => e.status), parent };
}

// Runs TLC on the log; null when neither Java nor Docker can run it.
function tlc(ctx, events) {
  const file = path.join(ctx.home, "spawn-trace.json");
  writeFileSync(file, JSON.stringify({ cap: SPAWN_MAX_CHILDREN, events }));
  const run = spawnSync(process.execPath, [TLC, "--trace", "SpawnCap", file], { encoding: "utf8", env: process.env });
  const out = `${run.stdout}${run.stderr}`;
  return /no Java .* and no Docker/.test(out) ? null : { ok: run.status === 0, out };
}

function accept(t, ctx, events) {
  const result = tlc(ctx, events);
  if (!result) return t.skip("no Java or Docker for TLC");
  assert.ok(result.ok, result.out);
}

test("a timed-out spawn whose claim passed, the cap filling behind it, and the late session's release form a SpawnCap behaviour", async (t) => {
  const run = await scenario(t, "after");
  const late = run.spawn("late child");
  await run.atHold;
  await assert.rejects(late, { status: 504 });
  const outcomes = [];
  for (let i = 0; i < SPAWN_MAX_CHILDREN; i++) outcomes.push(await run.status(`child ${i}`));
  assert.deepEqual(outcomes, [...Array(SPAWN_MAX_CHILDREN - 1).fill("started"), 429]);
  run.release();
  await until(async () => (await run.status("after")) === "started", "a free slot");
  for (const r of run.runner.list().filter((r) => r.session !== run.parent && r.status !== "ended")) await run.runner.close(r.session);
  const actions = new Set(run.events.map((e) => e.action));
  for (const action of ["Admit", "Check", "Timeout", "Refuse", "Register", "Return", "Settle", "ReleaseCancelled", "End"]) assert.ok(actions.has(action), `no ${action} in the log`);
  accept(t, run.ctx, run.events);
});

test("a spawn cancelled before its claim check ends without a session and frees its slot when its workflow stops", async (t) => {
  const run = await scenario(t, "before");
  const late = run.spawn("late child");
  await run.atHold;
  await assert.rejects(late, { status: 504 });
  run.release();
  await until(() => run.events.some((e) => e.action === "Settle"), "the cancelled workflow to stop");
  assert.deepEqual(run.events.filter((e) => e.action !== "Admit").map((e) => [e.action, e.aborted ?? null, e.count]), [["Timeout", null, 1], ["Check", true, 1], ["Settle", null, 0]]);
  accept(t, run.ctx, run.events);
});

test("TLC rejects a log whose count disagrees with the spec", async (t) => {
  const run = await scenario(t, "none");
  assert.equal(await run.status("child"), "started");
  const bad = run.events.map((e) => (e.action === "Return" ? { ...e, count: e.count + 1 } : e));
  const result = tlc(run.ctx, bad);
  if (!result) return t.skip("no Java or Docker for TLC");
  assert.equal(result.ok, false);
  assert.match(result.out, /rejected: no behaviour of the spec matches the log/);
});
