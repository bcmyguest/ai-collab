// A wedged pattern role must not hold its run open: a turn over the pad-restart threshold still hands off, the reaper
// fails a role stuck in a turn or idle past the limit however often its record is rewritten, settles a child run whose
// parent ended, and the operator can cancel a run through the runner.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventType } from "@ag-ui/core";
import { loadConfig } from "../lib/config.ts";
import { staleRoles } from "../lib/pattern-stall.ts";
import { runStatus, settleRun, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { listOwned } from "../lib/sessions/registry.ts";
import { runCli } from "../lib/cli.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const BUDGET_MS = 20_000;
const defaultsFile = (ctx) => join(ctx.home, ".config", "temmo", "defaults.json");
// An idle limit of 0.36 s stands in for hours.
const tinyIdle = (ctx) => writeFileSync(defaultsFile(ctx), JSON.stringify({ fallbacks: [], patternNudges: 0, patternIdleHours: 0.0001 }));

// Polls an async check until it returns a truthy value.
async function eventually(check, what, ms = BUDGET_MS) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// pm hands off with a PATTERN_ADVANCE line unless its prompt says "hang"; the fake reports 1234 context tokens per turn.
async function withRunner({ prompt = "Plan", env: extra = {} } = {}, fn) {
  const fake = await startFakeNtfy();
  const base = setup(fake);
  const env = { ...base.env, TEMMO_PEERS: "claude,operator,runner", ...extra };
  const ctx = { ...base, env, cfg: loadConfig(env, { cwd: base.root }) };
  let runner, control;
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(defaultsFile(ctx), JSON.stringify({ fallbacks: [], patternNudges: 0 }));
    await saveTeamText(ctx.cfg, "duo", `digraph duo {
      pm [agent=claude, prompt="${prompt}"];
      pm -> done [on="planned"];
    }`, ctx.env, {});
    const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
    const open = claude.open;
    claude.open = (options, context) => open(options, {
      ...context,
      emit(event) {
        if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes("handoff please")) {
          event = { ...event, delta: 'Backlog groomed.\nPATTERN_ADVANCE {"event":"planned","note":"9 tasks ready"}' };
        }
        context.emit(event);
      },
    });
    const instance = makeRunner(ctx, [claude]);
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

const ownedOf = (ctx, address) => listOwned(ctx.cfg).find((record) => record.address === address);

test("a role turn that ends over the pad-restart threshold still takes its PATTERN_ADVANCE handoff", async () => {
  // The fake reports 1234 tokens: over this threshold every turn would restart the conversation.
  await withRunner({ env: { TEMMO_PAD_RESTART_TOKENS: "1000" } }, async ({ ctx, claude }) => {
    const started = await startRun(ctx.cfg, "duo", "handoff please", ctx.env);
    const run = await eventually(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "the run to settle");
    assert.equal(run.status, "done", run.error);
    assert.deepEqual(run.handoffs.map(({ from, to, on }) => ({ from, to, on })), [{ from: "pm", to: "done", on: "planned" }]);
    assert.equal(claude.calls.filter((call) => call.op === "send").length, 1, "the handoff turn did not restart into a second turn");
  });
});

test("the reaper fails a role whose turn produced no harness activity past the idle limit", async () => {
  await withRunner({ prompt: "hang" }, async ({ ctx, runner, durable }) => {
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    await until(() => ownedOf(ctx, started.session)?.status === "running", "pm turn running", BUDGET_MS);
    assert.deepEqual(await runner.reapPatternRuns(), [], "a fresh turn is not stuck");
    tinyIdle(ctx);
    const acted = await eventually(async () => { const out = await runner.reapPatternRuns(); return out.length ? out : null; }, "the reaper to act");
    assert.equal(acted[0].action, "fail");
    assert.match(acted[0].reason, /^role pm stuck in a turn since /);
    assert.equal(runStatus(ctx.cfg, started.id).status, "failed");
    assert.notEqual((await durable.status(`pattern-${started.id}`)).status, "PENDING");
    await until(() => ownedOf(ctx, started.session)?.status === "ended", "pm session released", BUDGET_MS);
  });
});

test("the idle clock reads the role's last turn, not a record rewrite", () => {
  const hour = 3_600_000;
  const now = 10 * hour;
  const run = { status: "running", startedAt: now - 7 * hour, live: [{ role: "pm", index: 0 }], sessions: { pm: "claude#aaaaaaaaaaaaaaaa" }, handoffs: [] };
  const limits = { now, offlineMs: 600_000, idleMs: 6 * hour };
  // A runner restart or a resume saved the record a minute ago; the last turn ended 6.5 hours ago.
  const idle = { status: "idle", run: null, lastTurnAt: now - 6.5 * hour, updatedAt: now - 60_000 };
  assert.deepEqual(staleRoles(run, new Map([["claude#aaaaaaaaaaaaaaaa", idle]]), limits).map(({ state, action }) => ({ state, action })), [{ state: "idle", action: "fail" }]);
  // A turn with no harness event for 6.5 hours is stuck, whether or not its run events reached the record.
  for (const turn of [{ id: "r1", startedAt: now - 6.5 * hour }, null]) {
    const running = { status: "running", run: turn, lastTurnAt: now - 6.5 * hour, updatedAt: now - 60_000 };
    const owned = new Map([["claude#aaaaaaaaaaaaaaaa", running]]);
    assert.deepEqual(staleRoles(run, owned, { ...limits, activity: () => now - 6.5 * hour }).map(({ state, action }) => ({ state, action })), [{ state: "stuck", action: "fail" }]);
    assert.deepEqual(staleRoles(run, owned, { ...limits, activity: () => now - 60_000 }), [], "a turn still producing events is not stuck");
  }
});

test("the runner stamps a pattern role's owned record with its last turn", async () => {
  await withRunner({}, async ({ ctx }) => {
    const before = Date.now();
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    const record = await until(() => { const r = ownedOf(ctx, started.session); return r?.status === "idle" ? r : null; }, "pm idle", BUDGET_MS);
    assert.ok(record.lastTurnAt >= before, JSON.stringify(record));
  });
});

// A child run as a call node seeds it: running, under a parent that is settled.
function writeRun(ctx, run) {
  const dir = join(ctx.cfg.stateDir, "runner", "pattern-runs", ctx.cfg.project);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${run.id}.json`), JSON.stringify(run));
}
const definition = { name: "feature", roles: [{ id: "builder", harness: "claude" }], handoffs: [{ from: "builder", to: "done", on: "done", required: true }] };
const childRun = (id, parent) => ({
  id, openshell: true, runner: true, pattern: "feature", definition, task: "Build", status: "running", active: "builder",
  live: [{ role: "builder", index: 0 }], sessions: {}, instances: {}, arrivals: {}, visits: { builder: [1] }, handoffs: [], notes: [],
  startedAt: Date.now(), parent: { run: parent, role: "feature", index: 0 },
});

test("the reaper settles a running child run whose parent run already ended", async () => {
  await withRunner({}, async ({ ctx, runner }) => {
    writeRun(ctx, { ...childRun("parentfailed01", "nosuchparent"), pattern: "factory", status: "failed", error: "could not start feature", parent: undefined });
    writeRun(ctx, childRun("orphanchild001", "parentfailed01"));
    writeRun(ctx, childRun("orphanchild002", "parentmissing1"));
    const acted = await runner.reapPatternRuns();
    assert.deepEqual(acted.map(({ run, action }) => ({ run, action })).sort((a, b) => a.run.localeCompare(b.run)), [
      { run: "orphanchild001", action: "fail" }, { run: "orphanchild002", action: "fail" },
    ]);
    assert.match(runStatus(ctx.cfg, "orphanchild001").error, /parent run parentfailed01 is failed/);
    assert.match(runStatus(ctx.cfg, "orphanchild002").error, /parent run parentmissing1 is missing/);
  });
});

async function cli(ctx, argv, { agent = false } = {}) {
  let stdout = "", stderr = "";
  const code = await runCli(argv, { env: { ...ctx.env, TEMMO_PEER: "operator" }, agent, readStdin: async () => "", stdout: { write: (s) => { stdout += s; } }, stderr: { write: (s) => { stderr += s; } } });
  return { code, stdout, stderr };
}

test("pattern cancel settles the run, cancels its workflow, releases its sessions and cancels its child runs", async () => {
  await withRunner({ prompt: "hang" }, async ({ ctx, durable }) => {
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    await until(() => ownedOf(ctx, started.session)?.status === "running", "pm turn running", BUDGET_MS);
    writeRun(ctx, childRun("childofcancel1", started.id));
    const refused = await cli(ctx, ["pattern", "cancel", started.id, "wedged PM"], { agent: true });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /operator/);
    assert.equal(runStatus(ctx.cfg, started.id).status, "running");
    const missing = await cli(ctx, ["pattern", "cancel", started.id]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /usage: pattern cancel <run-id> "<reason>"/);
    const done = await cli(ctx, ["pattern", "cancel", started.id, "wedged", "PM"]);
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, new RegExp(`^${started.id}\tfailed\t`));
    const run = runStatus(ctx.cfg, started.id);
    assert.equal(run.status, "failed");
    assert.equal(run.error, "operator: wedged PM");
    assert.equal((await durable.status(`pattern-${started.id}`)).status, "CANCELLED");
    await until(() => ownedOf(ctx, started.session)?.status === "ended", "pm session released", BUDGET_MS);
    assert.equal(runStatus(ctx.cfg, "childofcancel1").status, "failed");
    assert.match(runStatus(ctx.cfg, "childofcancel1").error, /parent run .* cancelled/);
  });
});

test("pattern cancel cleans up a run that was settled by hand: its workflow and sessions still go", async () => {
  await withRunner({}, async ({ ctx, durable }) => {
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    await until(() => ownedOf(ctx, started.session)?.status === "idle", "pm idle", BUDGET_MS);
    await settleRun({ ...ctx.cfg, peer: "operator", session: "" }, started.id, "operator: cancelled by hand");
    assert.equal((await durable.status(`pattern-${started.id}`)).status, "PENDING", "settleRun alone leaves the workflow open");
    const done = await cli(ctx, ["pattern", "cancel", started.id, "clean up"]);
    assert.equal(done.code, 0, done.stderr);
    const run = runStatus(ctx.cfg, started.id);
    assert.equal(run.error, "operator: cancelled by hand", "the first settle reason stays");
    assert.equal((await durable.status(`pattern-${started.id}`)).status, "CANCELLED");
    await until(() => ownedOf(ctx, started.session)?.status === "ended", "pm session released", BUDGET_MS);
  });
});
