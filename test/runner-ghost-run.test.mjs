// Regression: an owned record left at status "running" with run null (a "ghost" turn: no run, no harness turn to finish it)
// must not stay that way. Boot reconciles it, and close() of a session with no run ends it at once instead of waiting
// on a run that will never finish. A Claude pad restart left such ghosts: the fresh conversation emitted its run events
// under a new threadId, which the runner drops.
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../lib/config.ts";
import { readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createClaudeAdapter } from "../runner/adapters/claude.ts";
import { CLOSE_WAIT_MS } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { wrapOpen } from "./helpers/fake-adapter-hooks.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

async function context(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  return ctx;
}

// Starts one idle session on a first runner, stops it, and rewrites the owned record into the ghost state.
async function ghostAcrossRestart(t, ctx, { closeFirst = false } = {}) {
  const first = makeRunner(ctx, [createFakeAdapter({ harness: "codex" })]).runner;
  await first.boot();
  const { session, nativeId } = await first.start({ project: "demo", harness: "codex", prompt: "first" });
  await until(() => first.get(session).status === "idle", "idle");
  if (closeFirst) assert.equal((await first.close(session)).status, "ended");
  await first.stop();
  const label = sessionLabel(nativeId);
  writeOwned(ctx.cfg, { ...readOwned(ctx.cfg, label), status: "running", run: null });
  const second = makeRunner(ctx, [createFakeAdapter({ harness: "codex" })]).runner;
  t.after(() => second.stop());
  await second.boot();
  return { second, session, label };
}

test("boot reconciles a running record with no run to idle when its workflow is still pending", async (t) => {
  const ctx = await context(t);
  const { second, session, label } = await ghostAcrossRestart(t, ctx);
  assert.equal(readOwned(ctx.cfg, label).status, "idle");
  assert.equal(second.get(session).status, "idle");
  const started = Date.now();
  assert.equal((await second.close(session)).status, "ended");
  assert.ok(Date.now() - started < CLOSE_WAIT_MS / 2, "close did not wait for a run");
  assert.equal(readOwned(ctx.cfg, label).status, "ended");
});

test("boot ends a running record with no run whose workflow is gone", async (t) => {
  const ctx = await context(t);
  const { label } = await ghostAcrossRestart(t, ctx, { closeFirst: true });
  const record = readOwned(ctx.cfg, label);
  assert.equal(record.status, "ended");
  assert.equal(record.run, null);
});

test("close of a session whose turn never started a run ends it at once", async (t) => {
  const ctx = await context(t);
  // The harness accepts the input but its run events never reach the runner (a dropped RUN_STARTED/RUN_FINISHED).
  const base = createFakeAdapter({ harness: "codex" });
  const adapter = wrapOpen(base, async (options, c, open) => {
    const handle = await open(options, c);
    return { ...handle, send: async () => ({ runId: "never-started" }) };
  });
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(() => runner.stop());
  await runner.boot();
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
  await until(() => readOwned(ctx.cfg, sessionLabel(nativeId))?.status === "running", "running");
  assert.equal(runner.get(session).run, null);
  const started = Date.now();
  const closed = await runner.close(session);
  assert.equal(closed.status, "ended");
  assert.ok(Date.now() - started < CLOSE_WAIT_MS / 2, `close waited ${Date.now() - started} ms`);
  assert.equal(readOwned(ctx.cfg, sessionLabel(nativeId)).status, "ended");
});

// A minimal SDK query(): each user message gets one assistant reply and a result.
function fakeQuery() {
  const queries = [];
  function query({ prompt, options }) {
    const items = [];
    let wake = null;
    let ended = false;
    const push = (item) => { items.push(item); wake?.(); wake = null; };
    const record = { options };
    queries.push(record);
    (async () => {
      for await (const message of prompt) {
        push({ type: "assistant", uuid: "a-1", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text: "ok" }] } });
        push({ type: "result", subtype: "success", is_error: false });
        void message;
      }
    })();
    return {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (items.length) { yield items.shift(); continue; }
          if (ended) return;
          await new Promise((resolve) => { wake = resolve; });
        }
      },
      async initializationResult() { return { models: [], commands: [] }; },
      async interrupt() {},
      async setModel() {},
      async setPermissionMode() {},
      async getContextUsage() { return { totalTokens: 1, maxTokens: 200000 }; },
      close() { ended = true; wake?.(); wake = null; },
    };
  }
  return { query, queries };
}

for (const op of ["restart", "resume"]) {
  test(`a Claude ${op} after a pad restart keeps the session's address as the run threadId`, async () => {
    const sdk = fakeQuery();
    const events = [];
    const ctx = { emit: (e) => events.push(e), log: () => {}, signal: new AbortController().signal };
    const adapter = createClaudeAdapter({ query: sdk.query });
    // After a pad restart the record's nativeId is the fresh conversation's, no longer the one its address came from.
    const record = { address: "claude#aaaaaaaaaaaaaaaa", label: "aaaaaaaaaaaaaaaa", nativeId: "11111111-2222-4333-8444-555555555555", cwd: "/tmp/demo", permissionMode: "auto", place: "folder" };
    const handle = await adapter[op](record, ctx, { PATH: "/usr/bin" });
    try {
      await handle.send({ text: "go" });
      await until(() => events.some((e) => e.type === EventType.RUN_FINISHED), "run finished");
      for (const e of events.filter((e) => e.type === EventType.RUN_STARTED || e.type === EventType.RUN_FINISHED)) assert.equal(e.threadId, record.address);
      assert.equal(sdk.queries[0].options.env.AI_COLLAB_PARENT, record.address);
    } finally {
      await handle.close();
    }
  });
}
