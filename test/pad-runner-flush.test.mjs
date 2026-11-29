// The runner writes the pad's changes and verification once per turn end, not per event, and skips a pad-off session
// (docs/roadmap.md stage 3, piece 3). A scripted adapter emits real tool-call shapes and holds its turn open.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../lib/config.ts";
import { readPad } from "../lib/pad.ts";
import { PERMISSION_MODES } from "../runner/contract.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const chunk = (toolCallId, toolCallName, input) => ({ type: EventType.TOOL_CALL_CHUNK, toolCallId, toolCallName, delta: JSON.stringify(input) });
const result = (toolCallId, toolCallName, content, failed = false) => ({
  type: EventType.TOOL_CALL_RESULT, toolCallId, messageId: `${toolCallId}:result`, role: "tool", content,
  metadata: { aiCollab: { toolCallName, failed } },
});

// An adapter whose turns are scripted: each send emits RUN_STARTED and the queued events, then waits for finish().
function scriptedAdapter({ harness = "codex" } = {}) {
  const scripts = [];
  const state = { emitted: 0 };
  let ctx = null, nativeId = "", finishRun = null, runs = 0;
  const handle = {
    nativeId: "",
    async send(input) {
      const runId = `r${++runs}`;
      const script = scripts.shift() ?? [];
      const threadId = `${harness}#${sessionLabel(nativeId)}`;
      finishRun = () => { finishRun = null; ctx.emit({ type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: "success" } }); };
      setImmediate(() => {
        ctx.emit({
          type: EventType.RUN_STARTED, threadId, runId,
          input: { threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
        });
        for (const event of script) { ctx.emit(event); state.emitted += 1; }
      });
      return { runId };
    },
    async steer() {},
    async interrupt() { finishRun?.(); },
    async respond() {},
    async setPermissionMode() {},
    async contextUsage() { return { tokens: 1, window: 2 }; },
    resumeData: () => ({ scripted: true }),
    async close() { finishRun?.(); },
  };
  return {
    harness,
    state,
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: PERMISSION_MODES },
    async available() { return { ok: true }; },
    async open(_options, context) { ctx = context; nativeId = `scripted-${randomUUID()}`; handle.nativeId = nativeId; return handle; },
    async resume(record, context) { ctx = context; nativeId = record.nativeId; handle.nativeId = nativeId; return handle; },
    async listModels() { return [{ id: "scripted-1", default: true }]; },
    async shutdown() {},
    script: (events) => scripts.push(events),
    finish: () => finishRun?.(),
  };
}

// Starts a session, runs one scripted turn, and returns the runner, the session address and the pad config.
async function sessionWithTurn(t, { padOff = false, turn = [] } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const adapter = scriptedAdapter({ harness: "codex" });
  const { runner } = makeRunner(ctx, [adapter], { watch: false });
  await runner.boot();
  t.after(() => runner.stop());
  adapter.script(turn);
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "turn one", ...(padOff ? { pad: false } : {}) });
  return { runner, adapter, session, address: `codex#${sessionLabel(nativeId)}`, padCfg: { ...ctx.cfg, peer: "codex", session: sessionLabel(nativeId) } };
}

const EDIT = [chunk("c1", "Edit", { file_path: "lib/pad.ts", old_string: "a", new_string: "b" }), result("c1", "Edit", "updated")];
const TEST = [chunk("c2", "Bash", { command: "npm test" }), result("c2", "Bash", "# pass 12\n# fail 0")];

test("tool calls reach the pad once, at the turn's end, not per event", async (t) => {
  const { runner, adapter, session, address, padCfg } = await sessionWithTurn(t, { turn: [...EDIT, ...TEST] });
  await until(() => adapter.state.emitted === 4, "tool events emitted");
  assert.equal(runner.get(session).status, "running");
  assert.equal(readPad(padCfg, address), null, "nothing is written while the turn runs");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  const pad = readPad(padCfg, address);
  assert.equal(pad.changes, "Edited lib/pad.ts");
  assert.equal(pad.verification, "npm test: 12 passed, 0 failed");
});

test("each turn flushes once: the next turn adds its lines and replaces its command's result", async (t) => {
  const { runner, adapter, session, address, padCfg } = await sessionWithTurn(t, { turn: [...EDIT, ...TEST] });
  await until(() => adapter.state.emitted === 4, "first turn's tool events emitted");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  adapter.script([chunk("c3", "Write", { file_path: "lib/pad-activity.ts", content: "x" }), result("c3", "Write", "created"),
    chunk("c4", "Bash", { command: "npm test" }), result("c4", "Bash", "# pass 0\n# fail 3", true)]);
  await runner.send(session, { text: "turn two" });
  await until(() => adapter.state.emitted === 8, "second turn's tool events emitted");
  assert.equal(readPad(padCfg, address).verification, "npm test: 12 passed, 0 failed", "the running turn has not flushed yet");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  const pad = readPad(padCfg, address);
  assert.equal(pad.changes, "Edited lib/pad.ts\nWrote lib/pad-activity.ts");
  assert.equal(pad.verification, "npm test: 0 passed, 3 failed", "the latest result per command wins");
});

test("a session started with pad false records nothing", async (t) => {
  const { runner, adapter, session, address, padCfg } = await sessionWithTurn(t, { padOff: true, turn: [...EDIT, ...TEST] });
  await until(() => adapter.state.emitted === 4, "tool events emitted");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  assert.equal(readPad(padCfg, address), null, "a pad-off session gets no pad file");
});
