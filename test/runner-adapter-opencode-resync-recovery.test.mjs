// OpenCode adapter: a run whose terminal event arrived while the stream was down is recovered from the
// server's message list when the turn finished, and only ends in error when nothing can be recovered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventType } from "@ag-ui/core";
import { createOpenCodeAdapter } from "../runner/adapters/opencode.ts";
import { fakeOpencodeService } from "./helpers/fake-opencode-service.mjs";

const SID = "ses_test";

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function fakeCtx() {
  const events = [];
  return { events, emit: (e) => events.push(e), log: () => {}, signal: new AbortController().signal };
}

const ofType = (ctx, type) => ctx.events.filter((e) => e.type === type);

// A session with a run started; the stream is then dropped and the session flips idle, so the next
// reconnect resyncs and finds the run open with the turn already over. `script` is applied after the
// run starts and before the drop, so its message timestamps fall inside the run.
async function openWithDroppedRun(svc, ctx, script = () => []) {
  const adapter = createOpenCodeAdapter({ env: svc.env, retryMs: 20 });
  const handle = await adapter.open({ cwd: "/work", permission: { autoReply: [], reply: "once" } }, ctx);
  await until(() => svc.streams.length, "event stream");
  const { runId } = await handle.send({ text: "work" });
  svc.emit({ type: "session.execution.started", data: { sessionID: SID } });
  await until(() => ofType(ctx, EventType.RUN_STARTED).length, "RUN_STARTED");
  svc.messages[SID] = script();
  svc.dropStreams();
  svc.status[SID] = "idle";
  return { adapter, handle, runId };
}

const assistant = (id, { text, finish = "stop", completed = Date.now() } = {}) => ({
  id, type: "assistant", time: { created: completed - 100, completed }, finish,
  content: text === undefined ? [] : [{ type: "text", text }],
});

test("opencode replays the finished answer and ends the recovered run as success", async () => {
  const svc = await fakeOpencodeService();
  const ctx = fakeCtx();
  const { adapter, handle, runId } = await openWithDroppedRun(svc, ctx, () => [assistant("msg_final", { text: "the answer you missed" })]);
  try {
    await until(() => ofType(ctx, EventType.RUN_FINISHED).length, "RUN_FINISHED after resync");
    assert.equal(ofType(ctx, EventType.RUN_ERROR).length, 0);
    assert.equal(ofType(ctx, EventType.RUN_FINISHED)[0].runId, runId);
    assert.deepEqual(ofType(ctx, EventType.RUN_FINISHED)[0].outcome, { type: "success" });
    const texts = ofType(ctx, EventType.TEXT_MESSAGE_CHUNK);
    assert.equal(texts.length, 1);
    assert.equal(texts[0].delta, "the answer you missed");
    assert.equal(texts[0].messageId, "msg_final");
    await handle.close();
  } finally {
    await adapter.shutdown();
    await svc.close();
  }
});

test("opencode keeps the error when the recovered assistant message failed", async () => {
  const svc = await fakeOpencodeService();
  const ctx = fakeCtx();
  const { adapter, handle, runId } = await openWithDroppedRun(svc, ctx, () => [assistant("msg_bad", { text: "", finish: "error" })]);
  try {
    const err = await until(() => ofType(ctx, EventType.RUN_ERROR)[0], "RUN_ERROR for the failed turn");
    assert.equal(err.metadata.aiCollab.runId, runId);
    assert.equal(ofType(ctx, EventType.RUN_FINISHED).length, 0);
    await handle.close();
  } finally {
    await adapter.shutdown();
    await svc.close();
  }
});

test("opencode keeps the error when no message belongs to the run", async () => {
  const svc = await fakeOpencodeService();
  const ctx = fakeCtx();
  const { adapter, handle } = await openWithDroppedRun(svc, ctx, () => [assistant("msg_old", { text: "from an earlier turn", completed: Date.now() - 60_000 })]);
  try {
    await until(() => ofType(ctx, EventType.RUN_ERROR).length, "RUN_ERROR when only an older message exists");
    assert.equal(ofType(ctx, EventType.RUN_FINISHED).length, 0);
    await handle.close();
  } finally {
    await adapter.shutdown();
    await svc.close();
  }
});

test("opencode does not replay text the run already streamed", async () => {
  const svc = await fakeOpencodeService();
  const ctx = fakeCtx();
  const adapter = createOpenCodeAdapter({ env: svc.env, retryMs: 20 });
  const handle = await adapter.open({ cwd: "/work", permission: { autoReply: [], reply: "once" } }, ctx);
  await until(() => svc.streams.length, "event stream");
  const { runId } = await handle.send({ text: "work" });
  svc.emit({ type: "session.execution.started", data: { sessionID: SID } });
  await until(() => ofType(ctx, EventType.RUN_STARTED).length, "RUN_STARTED");
  svc.emit({ type: "session.text.ended", data: { sessionID: SID, assistantMessageID: "msg_1", text: "partial " } });
  await until(() => ofType(ctx, EventType.TEXT_MESSAGE_CHUNK).length, "partial text");
  try {
    svc.messages[SID] = [assistant("msg_1", { text: "partial answer" })];
    svc.dropStreams();
    svc.status[SID] = "idle";
    await until(() => ofType(ctx, EventType.RUN_FINISHED).length, "RUN_FINISHED");
    assert.equal(ofType(ctx, EventType.RUN_FINISHED)[0].runId, runId);
    const texts = ofType(ctx, EventType.TEXT_MESSAGE_CHUNK);
    assert.equal(texts.length, 1, "the streamed partial is not replayed");
    assert.equal(texts[0].delta, "partial ");
    await handle.close();
  } finally {
    await adapter.shutdown();
    await svc.close();
  }
});

test("opencode ends a text-less finished turn as success", async () => {
  const svc = await fakeOpencodeService();
  const ctx = fakeCtx();
  const { adapter, handle, runId } = await openWithDroppedRun(svc, ctx, () => [assistant("msg_tools", { text: undefined })]); // a turn that ended on tool calls
  try {
    await until(() => ofType(ctx, EventType.RUN_FINISHED).length, "RUN_FINISHED");
    assert.equal(ofType(ctx, EventType.RUN_FINISHED)[0].runId, runId);
    assert.equal(ofType(ctx, EventType.TEXT_MESSAGE_CHUNK).length, 0);
    await handle.close();
  } finally {
    await adapter.shutdown();
    await svc.close();
  }
});
