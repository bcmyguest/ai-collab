// First-turn context: the runner keeps each session's first-turn context tokens on its record, keyed to its pattern role;
// the threshold default stays pinned; a role's tool set keeps only the bus tools its responsibility names.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { sessionLabel, padRestartTokens, PAD_RESTART_TOKENS_DEFAULT } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { roleToolSet, roleDisallowedTools, ROLE_BASE_TOOLS } from "../lib/role-tools.ts";
import { createRunner } from "../runner/runner.ts";
import { PERMISSION_MODES } from "../runner/contract.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

// One turn per run: send starts it, finish() ends it, and contextUsage reports the tokens.
function tokenAdapter({ tokens }) {
  const calls = [];
  let ctx = null, finishRun = null, runs = 0;
  const handle = {
    nativeId: "",
    async send(input) {
      const runId = `r${++runs}`;
      const threadId = `codex#${sessionLabel(handle.nativeId)}`;
      calls.push({ op: "send", text: input.text });
      finishRun = () => { finishRun = null; ctx.emit({ type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: "success" } }); };
      setImmediate(() => ctx.emit({
        type: EventType.RUN_STARTED, threadId, runId,
        input: { threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
      }));
      return { runId };
    },
    async steer() {},
    async interrupt() { finishRun?.(); },
    async respond() {},
    async setPermissionMode() {},
    async contextUsage() { return { tokens: tokens(), window: 200_000 }; },
    resumeData: () => ({ kept: true }),
    async close() { calls.push({ op: "close" }); },
  };
  return {
    harness: "codex", calls,
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: PERMISSION_MODES },
    async available() { return { ok: true }; },
    async open(_options, context) { ctx = context; handle.nativeId = `ftc-${randomUUID()}`; calls.push({ op: "open" }); return handle; },
    async resume(record, context) { ctx = context; handle.nativeId = record.nativeId; return handle; },
    async listModels() { return []; },
    async shutdown() {},
    finish: () => finishRun?.(),
  };
}

async function startRole(t, { tokens = () => 1500, patternRole = "engineer", threshold = "0" } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  ctx.env.AI_COLLAB_PAD_RESTART_TOKENS = threshold;
  const adapter = tokenAdapter({ tokens });
  const logs = [];
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(ctx.db), env: ctx.env,
    startGapMs: 0, watch: false, pumpMs: 0, log: (line) => logs.push(line),
  });
  await runner.boot();
  t.after(() => runner.stop());
  const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "build it", patternRole });
  return { runner, adapter, logs, session };
}

test("the first turn's context tokens are recorded on the session, keyed to its pattern role", async (t) => {
  const { runner, adapter, logs, session } = await startRole(t, { tokens: () => 14_200 });
  await until(() => adapter.calls.some((c) => c.op === "send"), "first send");
  await until(() => runner.get(session).status === "running", "running");
  adapter.finish();
  await until(() => runner.get(session).firstTurnContext, "first-turn context recorded");
  assert.deepEqual(runner.get(session).firstTurnContext, { tokens: 14_200, role: "engineer", at: runner.get(session).firstTurnContext.at });
  assert.ok(logs.some((line) => line.includes("first-turn context 14200 tokens (role engineer)")), logs.join("\n"));
});

test("only the first turn is recorded; a later turn leaves the first count alone", async (t) => {
  let count = 14_200;
  const { runner, adapter, session } = await startRole(t, { tokens: () => count });
  await until(() => adapter.calls.some((c) => c.op === "send"), "first send");
  await until(() => runner.get(session).status === "running", "running");
  adapter.finish();
  await until(() => runner.get(session).firstTurnContext, "first-turn context recorded");
  count = 40_000;
  await runner.send(session, { text: "next" });
  await until(() => adapter.calls.filter((c) => c.op === "send").length === 2, "second send");
  await until(() => runner.get(session).status === "running", "running again");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  assert.equal(runner.get(session).firstTurnContext.tokens, 14_200);
});

test("a role that names no bus tool gets the base set only", () => {
  assert.deepEqual(roleToolSet("Do the thing and stop."), [...ROLE_BASE_TOOLS]);
  const deny = roleDisallowedTools("Do the thing and stop.");
  assert.ok(deny.includes("mcp__ai-collab__task_update"));
  assert.ok(!deny.includes("mcp__ai-collab__send"), "a base tool is never denied");
});

test("a role keeps the bus tools its responsibility names and denies the rest", () => {
  const responsibility = "Use task_update to mark the card and session_pad to note progress.";
  const names = roleToolSet(responsibility);
  assert.ok(names.includes("task_update"));
  assert.ok(names.includes("session_pad"));
  const deny = roleDisallowedTools(responsibility);
  assert.ok(!deny.includes("mcp__ai-collab__task_update"));
  assert.ok(deny.includes("mcp__ai-collab__team_start"));
});

test("the threshold default stays 50 000 tokens and an unset env reads it", () => {
  assert.equal(PAD_RESTART_TOKENS_DEFAULT, 50_000);
  assert.equal(padRestartTokens({}), 50_000);
});
