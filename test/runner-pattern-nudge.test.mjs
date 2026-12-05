// A pattern role whose turn ends with no handoff gets bounded nudge turns naming its events; with the nudges spent it
// fails over to its fallback, or the run fails.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventType } from "@ag-ui/core";
import { loadConfig } from "../lib/config.ts";
import { addTask, answerTask, askTask, readStore, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { dirname } from "node:path";
import { nudgePlan, patternNudges } from "../lib/pattern-nudge.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup } from "./helpers/runner-ctx.mjs";

const BUDGET_MS = 20_000;

async function eventually(check, what, ms = BUDGET_MS) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// A fake whose reply hands off once the input contains `trigger`; otherwise it only echoes.
function handingAdapter(harness, trigger, { onEvent = null } = {}) {
  const adapter = createFakeAdapter({ harness, capabilities: { places: ["openshell"] } });
  const open = adapter.open;
  adapter.open = (options, context) => open(options, {
    ...context,
    emit(event) {
      onEvent?.(event);
      if (trigger && event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes(trigger)) {
        event = { ...event, delta: 'Done.\nPATTERN_ADVANCE {"event":"planned"}' };
      }
      context.emit(event);
    },
  });
  return adapter;
}

async function withRunner({ dot, adapters, defaults = { fallbacks: [] } }, fn) {
  const fake = await startFakeNtfy();
  const base = setup(fake);
  const env = { ...base.env, TEMMO_PEERS: "claude,cursor,operator,runner" };
  const ctx = { ...base, env, cfg: loadConfig(env, { cwd: base.root }) };
  let runner, control;
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify(defaults));
    await saveTeamText(ctx.cfg, "duo", dot, ctx.env, {});
    const instance = makeRunner(ctx, adapters);
    runner = instance.runner;
    await runner.boot();
    control = await listenControl(runner, runnerSocket(ctx.env));
    await fn({ ctx, runner });
  } finally {
    await control?.close();
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
}

const DUO = `digraph duo {
  pm [agent=claude, prompt="Plan"];
  pm -> done [on="planned"];
}`;
const sends = (adapter) => adapter.calls.filter((call) => call.op === "send");

test("a role turn that ends without a handoff gets a nudge naming its events, and the nudged handoff advances", async () => {
  const claude = handingAdapter("claude", "without a handoff");
  await withRunner({ dot: DUO, adapters: [claude] }, async ({ ctx }) => {
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    const run = await eventually(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "the run to settle");
    assert.equal(run.status, "done", run.error);
    assert.deepEqual(run.handoffs.map(({ on }) => on), ["planned"]);
    const texts = sends(claude).map((call) => call.text);
    assert.equal(texts.length, 2);
    assert.match(texts[1], /your turn ended without a handoff \(nudge 1 of 2\)/);
    assert.match(texts[1], /Events you can send: "planned" -> done/);
  });
});

test("with the nudges spent and no fallback the run fails, naming the turns", async () => {
  const claude = handingAdapter("claude", null);
  await withRunner({ dot: DUO, adapters: [claude] }, async ({ ctx }) => {
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    const run = await eventually(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "the run to settle");
    assert.equal(run.status, "failed");
    assert.match(run.error, /ended 3 turns without a handoff/);
    assert.equal(sends(claude).length, 3, "the brief and two nudges");
  });
});

test("with the nudges spent the role fails over to its fallback model inside the run", async () => {
  const cursor = handingAdapter("cursor", null);
  const claude = handingAdapter("claude", "Plan");
  const dot = `digraph duo {
    pm [agent=cursor, prompt="Plan", fallback=claude];
    pm -> done [on="planned"];
  }`;
  await withRunner({ dot, adapters: [cursor, claude] }, async ({ ctx }) => {
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    const run = await eventually(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "the run to settle");
    assert.equal(run.status, "done", run.error);
    assert.equal(run.failovers.length, 1);
    assert.match(run.failovers[0].reason, /ended 3 turns without a handoff/);
    assert.equal(sends(cursor).length, 3);
  });
});

test("a turn that ends with an open operator question gets no nudge and no failover, and the answer's turn hands off", async () => {
  let ctxRef = null;
  let label = "";
  // The brief turn asks the operator (ask_question records the open question in the session's state) before it ends.
  const onEvent = (event) => {
    if (event.type === EventType.RUN_STARTED && !label) label = event.threadId.split("#")[1];
    if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes("Groom the backlog")) {
      const dir = join(ctxRef.cfg.stateDir, ctxRef.cfg.project, "sessions", "claude");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${label}.questions.json`), JSON.stringify({ open: [{ id: "0123456789ab", important: true, askedAt: Date.now() }] }));
    }
  };
  const claude = handingAdapter("claude", "answer: go ahead", { onEvent });
  await withRunner({ dot: DUO, adapters: [claude] }, async ({ ctx, runner }) => {
    ctxRef = ctx;
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    await eventually(() => runner.get(started.session).status === "idle" && sends(claude).length === 1, "the brief turn to end");
    await runner.send(started.session, { text: "answer: go ahead", messageIds: ["9000001"] });
    const run = await eventually(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "the run to settle");
    assert.equal(run.status, "done", run.error);
    assert.equal(run.failovers, undefined);
    assert.deepEqual(sends(claude).map((call) => call.text.includes("without a handoff")), [false, false], "no nudge between the question and the answer");
  });
});

test("patternNudges 0 turns nudging off; the count starts over on a new entry and skips sessions with no live role", async () => {
  const claude = handingAdapter("claude", null);
  await withRunner({ dot: DUO, adapters: [claude], defaults: { fallbacks: [], patternNudges: 0 } }, async ({ ctx }) => {
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    await eventually(() => sends(claude).length === 1 && runStatus(ctx.cfg, started.id).status === "running", "the first turn");
    assert.equal(runStatus(ctx.cfg, started.id).status, "running");
  });
  const run = { id: "run000001", status: "running", startedAt: 1, live: [{ role: "pm", index: 0 }], sessions: { pm: "claude#a" }, instances: { pm: ["claude#a"] }, handoffs: [], definition: { handoffs: [{ from: "pm", to: "done", on: "planned" }] } };
  assert.equal(nudgePlan(run, "claude#a", null, 2).action, "nudge");
  assert.equal(nudgePlan(run, "claude#a", { run: "run000001", since: 1, count: 2 }, 2).action, "exhausted");
  // A handoff into the role moves its entry, so the count starts over.
  const reentered = { ...run, handoffs: [{ from: "x", to: "pm", instance: "0", at: 5 }] };
  assert.equal(nudgePlan(reentered, "claude#a", { run: "run000001", since: 1, count: 2 }, 2).action, "nudge");
  assert.equal(nudgePlan(run, "claude#b", null, 2).action, "none", "a session holding no live role");
  assert.equal(nudgePlan({ ...run, status: "suspended" }, "claude#a", null, 2).action, "none");
  assert.equal(patternNudges({ HOME: "/nonexistent", XDG_CONFIG_HOME: "/nonexistent" }), 2);
});

test("a turn that ends with an open task question gets no nudge and no failover, and the answer's turn hands off", async () => {
  let ctxRef = null;
  let label = "";
  // The brief turn puts a question on the task store (task_update ask) before it ends; the store is what the runner reads.
  const onEvent = (event) => {
    if (event.type === EventType.RUN_STARTED && !label) label = event.threadId.split("#")[1];
    if (event.type === EventType.TEXT_MESSAGE_CHUNK && event.delta.includes("Groom the backlog")) {
      const file = taskStoreFile(ctxRef.cfg.project, ctxRef.env);
      mkdirSync(dirname(file), { recursive: true });
      const doc = { v: 1, tasks: [] };
      addTask(doc, { id: "groom", title: "Groom the backlog" }, 1);
      askTask(doc, "groom", { text: "Ship it?", options: ["Yes", "No"], by: `claude#${label}` }, 2);
      writeStore(file, doc);
    }
  };
  const claude = handingAdapter("claude", "answer: go ahead", { onEvent });
  await withRunner({ dot: DUO, adapters: [claude] }, async ({ ctx, runner }) => {
    ctxRef = ctx;
    const started = await startRun(ctx.cfg, "duo", "Groom the backlog", ctx.env);
    await eventually(() => runner.get(started.session).status === "idle" && sends(claude).length === 1, "the brief turn to end");
    // The operator answers the task question, then the answer's turn runs.
    const file = taskStoreFile(ctx.cfg.project, ctx.env);
    const doc = readStore(file);
    answerTask(doc, "groom", { text: "Yes", by: "operator" });
    writeStore(file, doc);
    await runner.send(started.session, { text: "answer: go ahead", messageIds: ["9000002"] });
    const run = await eventually(() => { const r = runStatus(ctx.cfg, started.id); return r.status !== "running" ? r : null; }, "the run to settle");
    assert.equal(run.status, "done", run.error);
    assert.equal(run.failovers, undefined);
    assert.deepEqual(sends(claude).map((call) => call.text.includes("without a handoff")), [false, false], "no nudge between the question and the answer");
  });
});
