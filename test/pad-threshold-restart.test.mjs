// Threshold restart: a turn that ends with the context over AI_COLLAB_PAD_RESTART_TOKENS ends the harness
// conversation and opens a fresh one on the same record with the task and the pad
// (docs/roadmap.md stage 3, decision 5, piece 5).
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { updatePad } from "../lib/pad.ts";
import { createRunner } from "../runner/runner.ts";
import { PERMISSION_MODES } from "../runner/contract.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

const TASK = "ship the pad restart";

// An adapter whose turns the test holds open: send starts a run, finish() ends it; contextUsage reports tokens(),
// and a set `delta` rides mid-turn as a Codex-shaped STATE_DELTA /contextTokens instead.
function tokenAdapter({ tokens = () => 1500, delta = null } = {}) {
  const calls = [];
  const state = { emitted: 0 };
  let ctx = null, finishRun = null, runs = 0;
  const handle = {
    nativeId: "",
    async send(input) {
      const runId = `r${++runs}`;
      const threadId = `codex#${sessionLabel(handle.nativeId)}`;
      calls.push({ op: "send", text: input.text });
      finishRun = () => { finishRun = null; ctx.emit({ type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: "success" } }); };
      setImmediate(() => {
        ctx.emit({
          type: EventType.RUN_STARTED, threadId, runId,
          input: { threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
        });
        if (delta !== null) ctx.emit({ type: EventType.STATE_DELTA, delta: [{ op: "replace", path: "/contextTokens", value: delta }] });
      });
      return { runId };
    },
    async steer() {},
    async interrupt() { finishRun?.(); },
    async respond() {},
    async setPermissionMode() {},
    async contextUsage() { const t = tokens(); return t === null ? null : { tokens: t, window: 200_000 }; },
    resumeData: () => ({ kept: true }),
    async close() { calls.push({ op: "close" }); },
  };
  return {
    harness: "codex", calls, state,
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: PERMISSION_MODES },
    async available() { return { ok: true }; },
    async open(_options, context) { ctx = counting(context); handle.nativeId = `tok-${randomUUID()}`; calls.push({ op: "open" }); return handle; },
    async resume(record, context) { ctx = counting(context); handle.nativeId = record.nativeId; calls.push({ op: "resume", resume: record.resume }); return handle; },
    async listModels() { return []; },
    async shutdown() {},
    finish: () => finishRun?.(),
  };

  function counting(context) {
    return { ...context, emit: (e) => { state.emitted += 1; context.emit(e); } };
  }
}

// Starts one session whose turns the test finishes by hand; the runner logs into `logs`.
async function startSession(t, { threshold = "1000", tokens = () => 1500, delta = null, start = {} } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  ctx.env.AI_COLLAB_PAD_RESTART_TOKENS = threshold;
  const adapter = tokenAdapter({ tokens, delta });
  const logs = [];
  const durable = openDurable(ctx.db);
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", adapter]]), durable, env: ctx.env,
    startGapMs: 0, watch: false, pumpMs: 0, log: (line) => logs.push(line),
  });
  await runner.boot();
  t.after(() => runner.stop());
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: TASK, ...start });
  const label = sessionLabel(nativeId);
  return { runner, adapter, logs, session, cfg: ctx.cfg, label, padCfg: { ...ctx.cfg, peer: "codex", session: label } };
}

const sends = (adapter) => adapter.calls.filter((c) => c.op === "send");
const resumes = (adapter) => adapter.calls.filter((c) => c.op === "resume");
const closes = (adapter) => adapter.calls.filter((c) => c.op === "close");
const writePad = (padCfg, label) => updatePad(padCfg, { label, sections: { objective: "finish piece 5" } });
// The adapter emits RUN_STARTED (plus a scripted STATE_DELTA) and RUN_FINISHED per turn; wait for a turn to start.
const turnStarted = (adapter, turn, perTurn = 1) => until(() => adapter.state.emitted >= 2 * (turn - 1) * perTurn + 1, `turn ${turn} started`);

test("a turn that ends over the threshold restarts with the task and the pad, and the fresh start does not resume", async (t) => {
  const { runner, adapter, logs, session, padCfg, label } = await startSession(t);
  writePad(padCfg, label);
  await turnStarted(adapter, 1);
  adapter.finish();
  await until(() => sends(adapter).length === 2, "restart send");
  assert.equal(closes(adapter).length, 1, "the old conversation closed");
  assert.deepEqual(resumes(adapter).at(-1), { op: "resume", resume: undefined }, "the fresh handle carries no resume data");
  const text = sends(adapter).at(-1).text;
  assert.ok(text.startsWith(TASK), "the fresh prompt opens on the task");
  assert.match(text, /## Objective\nfinish piece 5/, "the pad follows the task");
  assert.ok(logs.some((line) => line.includes("restarted with its pad at 1500 context tokens")), logs.join("\n"));
});

test("the restart count can ride a mid-turn STATE_DELTA when the handle reports no usage", async (t) => {
  const { adapter, logs } = await startSession(t, { tokens: () => null, delta: 5000 });
  await turnStarted(adapter, 1, 2);
  adapter.finish();
  await until(() => sends(adapter).length === 2, "restart send");
  assert.ok(logs.some((line) => line.includes("restarted with its pad at 5000 context tokens")), logs.join("\n"));
});

test("a turn that ends under the threshold keeps its conversation", async (t) => {
  const { runner, adapter, session } = await startSession(t, { tokens: () => 500 });
  await turnStarted(adapter, 1);
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  await runner.send(session, { text: "next" });
  await until(() => sends(adapter).length === 2, "second send");
  assert.equal(sends(adapter).at(-1).text, "next");
  assert.equal(closes(adapter).length, 0, "nothing closed");
  assert.equal(resumes(adapter).length, 0, "no fresh handle");
});

test("the restart waits for the turn end: a mid-turn crossing restarts nothing until the turn finishes", async (t) => {
  const { runner, adapter, session } = await startSession(t, { tokens: () => null, delta: 5000 });
  await turnStarted(adapter, 1, 2);
  assert.equal(runner.get(session).status, "running", "the turn is still running");
  assert.equal(closes(adapter).length, 0, "no restart mid-turn");
  assert.equal(resumes(adapter).length, 0, "no fresh handle mid-turn");
  adapter.finish();
  await until(() => sends(adapter).length === 2, "restart send");
  assert.equal(closes(adapter).length, 1);
});

test("input queued at the turn end runs before any restart", async (t) => {
  const { runner, adapter, session } = await startSession(t);
  await turnStarted(adapter, 1);
  assert.equal((await runner.send(session, { text: "queued note" })).status, "queued");
  adapter.finish();
  await until(() => sends(adapter).length === 2, "the queued input's send");
  assert.equal(sends(adapter).at(-1).text, "queued note", "the queued input runs, not the restart");
  assert.equal(closes(adapter).length, 0, "no restart with input queued");
  assert.equal(resumes(adapter).length, 0);
});

test("a session started with pad false never restarts", async (t) => {
  const { runner, adapter, session } = await startSession(t, { start: { pad: false } });
  await turnStarted(adapter, 1);
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  assert.equal(closes(adapter).length, 0);
  assert.equal(resumes(adapter).length, 0);
});

test("padRestart false keeps the pad but skips the restart", async (t) => {
  const { runner, adapter, session, cfg, label, padCfg } = await startSession(t, { start: { padRestart: false } });
  writePad(padCfg, label);
  await turnStarted(adapter, 1);
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  assert.equal(closes(adapter).length, 0, "no restart");
  assert.equal(resumes(adapter).length, 0);
  const record = readOwned(cfg, label);
  assert.equal(record.padRestart, false, "the record carries the opt-out");
  assert.notEqual(record.padOff, true, "the pad itself stays on");
});

test("threshold 0 disables the restart", async (t) => {
  const { runner, adapter, session } = await startSession(t, { threshold: "0", tokens: () => 10_000_000 });
  await turnStarted(adapter, 1);
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  assert.equal(closes(adapter).length, 0);
  assert.equal(resumes(adapter).length, 0);
});

test("a fresh conversation still over the threshold stops the restarts for that session", async (t) => {
  const { runner, adapter, logs, session, cfg, label } = await startSession(t);
  await turnStarted(adapter, 1);
  adapter.finish();
  await until(() => sends(adapter).length === 2, "restart send");
  await turnStarted(adapter, 2);
  adapter.finish(); // the fresh conversation's first turn ends over the threshold too
  await until(() => logs.some((line) => line.includes("not restarting this session again")), "the stop line");
  assert.equal(closes(adapter).length, 1, "one restart only");
  assert.equal(readOwned(cfg, label).padRestart, false, "the session stops restarting for good");
  await runner.send(session, { text: "more" });
  await until(() => sends(adapter).length === 3, "a later turn");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  assert.equal(closes(adapter).length, 1, "still no second restart");
});
