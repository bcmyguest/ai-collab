// The pi adapter (runner/adapters/pi.ts) over a fake `pi --mode rpc` process (test/helpers/fake-pi.mjs).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import { eventProblem, PERMISSION_TABLE } from "../runner/contract.ts";
import { createPiAdapter, jsonLines } from "../runner/adapters/pi.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi.mjs", import.meta.url));
const APPROVAL_REQUESTED_NAME = "ai-collab.approval-requested";
const APPROVAL_RESOLVED_NAME = "ai-collab.approval-resolved";
// LINE SEPARATOR, which Node readline treats as a line end and JSON allows inside a string.
const LS = String.fromCharCode(0x2028);

function context() {
  const events = [];
  const ac = new AbortController();
  return { events, ctx: { emit: (event) => events.push(event), log: () => {}, signal: ac.signal } };
}

function harness() {
  const dir = tempDir({ after }, "ai-collab-pi-adapter-");
  const logFile = path.join(dir, "pi.log");
  const env = { PATH: process.env.PATH, FAKE_PI_LOG: logFile };
  const adapter = createPiAdapter({ env, stateDir: dir, bin: FAKE_PI });
  const frames = () => { try { return readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)); } catch { return []; } };
  const open = (ctx, permissionMode = "supervised") => adapter.open({ project: "demo", cwd: dir, permissionMode, permission: PERMISSION_TABLE.pi[permissionMode], place: "folder", env }, ctx);
  return { adapter, env, dir, frames, open };
}

const types = (events) => events.map((e) => e.type === EventType.CUSTOM ? e.name : e.type);

test("jsonLines splits on LF only, so a LINE SEPARATOR inside a string stays in its line", async () => {
  const stream = new PassThrough();
  const lines = [];
  jsonLines(stream, (line) => lines.push(line));
  stream.write(JSON.stringify({ a: "x" + LS + "y" }) + "\n" + '{"b"');
  stream.write(":1}\r\n");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [{ a: "x" + LS + "y" }, { b: 1 }]);
});

test("a prompt streams text and tool events, then idles with RUN_FINISHED success", async () => {
  const h = harness();
  const { events, ctx } = context();
  const handle = await h.open(ctx);
  try {
    assert.match(handle.nativeId, /^[0-9a-f-]{36}$/);
    assert.match(handle.resumeData().sessionFile, /\.jsonl$/);
    const [argv] = h.frames();
    assert.deepEqual(argv.argv.slice(0, 2), ["--mode", "rpc"]);
    assert.match(argv.argv[argv.argv.indexOf("-e") + 1], /lib\/pi-extension\.mjs$/);
    assert.equal(argv.owned, "pi");
    assert.equal(argv.approvals, "1");
    const { runId } = await handle.send({ text: "hello" });
    await until(() => events.some((e) => e.type === EventType.RUN_FINISHED), "run finished");
    assert.deepEqual(types(events), [EventType.RUN_STARTED, EventType.TEXT_MESSAGE_CHUNK, EventType.TOOL_CALL_CHUNK, EventType.TOOL_CALL_RESULT, EventType.TEXT_MESSAGE_CHUNK, EventType.RUN_FINISHED]);
    for (const event of events) assert.equal(eventProblem(event), null, JSON.stringify(event));
    assert.equal(events[0].runId, runId);
    assert.equal(events.at(-1).outcome.type, "success");
    assert.equal(events.filter((e) => e.type === EventType.TEXT_MESSAGE_CHUNK).map((e) => e.delta).join(""), "hello done");
    assert.equal(events[2].toolCallName, "send_to_all");
    assert.equal(events[3].content, "sent");
    assert.deepEqual(await handle.contextUsage(), { tokens: 600, window: 2000 });
    assert.deepEqual(await handle.compact(), { before: 1234 });
    await handle.setModel("halogen/halogen-qwen3.8-flash-next");
    const setModel = h.frames().find((f) => f.type === "set_model");
    assert.deepEqual([setModel.provider, setModel.modelId], ["halogen", "halogen-qwen3.8-flash-next"]);
  } finally {
    await handle.close();
  }
});

test("steer reaches the running turn, and abort ends a run with RUN_FINISHED cancelled", async () => {
  const h = harness();
  const { events, ctx } = context();
  const handle = await h.open(ctx);
  try {
    await handle.send({ text: "hang" });
    await until(() => events.some((e) => e.type === EventType.TEXT_MESSAGE_CHUNK), "first text");
    await handle.steer({ text: "look here" });
    await until(() => events.some((e) => e.type === EventType.RUN_FINISHED), "steered run end");
    assert.ok(events.some((e) => e.delta === "steered: look here"));
    assert.equal(h.frames().find((f) => f.type === "steer").message, "look here");

    events.length = 0;
    await handle.send({ text: "hang again" });
    await until(() => events.some((e) => e.type === EventType.TEXT_MESSAGE_CHUNK), "second text");
    await handle.interrupt();
    await until(() => events.some((e) => e.type === EventType.RUN_FINISHED), "cancelled run end");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const ends = events.filter((e) => e.type === EventType.RUN_FINISHED);
    assert.equal(ends.length, 1, "one end per run");
    assert.equal(ends[0].outcome.type, "cancelled");
    assert.ok(h.frames().some((f) => f.type === "abort"));
  } finally {
    await handle.close();
  }
});

test("a failed turn ends in RUN_ERROR and the session takes the next prompt", async () => {
  const h = harness();
  const { events, ctx } = context();
  const handle = await h.open(ctx);
  try {
    await handle.send({ text: "fail" });
    await until(() => events.some((e) => e.type === EventType.RUN_ERROR), "run error");
    for (const event of events) assert.equal(eventProblem(event), null, JSON.stringify(event));
    await handle.send({ text: "hello" });
    await until(() => events.some((e) => e.type === EventType.RUN_FINISHED), "second run end");
  } finally {
    await handle.close();
  }
});

test("supervised asks before bash; the operator's answer reaches pi; full-access allows at once", async () => {
  const h = harness();
  const { events, ctx } = context();
  const handle = await h.open(ctx);
  try {
    await handle.send({ text: "approve" });
    const asked = await until(() => events.find((e) => e.name === APPROVAL_REQUESTED_NAME), "approval card");
    assert.equal(eventProblem(asked), null);
    assert.equal(asked.value.toolCallName, "bash");
    assert.equal(asked.value.summary, JSON.stringify({ command: "ls" }));
    await handle.respond(asked.value.interruptId, { behavior: "deny" });
    await until(() => events.some((e) => e.type === EventType.RUN_FINISHED), "denied run end");
    assert.equal(events.find((e) => e.name === APPROVAL_RESOLVED_NAME).value.reason, "denied");
    assert.equal(events.find((e) => e.type === EventType.TOOL_CALL_RESULT).metadata.aiCollab.failed, true);
    await assert.rejects(handle.respond(asked.value.interruptId, { behavior: "allow" }), /no open pi approval/);

    events.length = 0;
    await handle.setPermissionMode("full-access");
    await handle.send({ text: "approve" });
    await until(() => events.some((e) => e.type === EventType.RUN_FINISHED), "allowed run end");
    assert.equal(events.some((e) => e.name === APPROVAL_REQUESTED_NAME), false);
    assert.equal(events.find((e) => e.type === EventType.TOOL_CALL_RESULT).content, "a.txt");
  } finally {
    await handle.close();
  }
});

test("an agent_end pi will retry keeps the run open; a prompt pi handled ends it at once", async () => {
  const h = harness();
  const { events, ctx } = context();
  const handle = await h.open(ctx);
  try {
    await handle.send({ text: "retry" });
    await until(() => events.some((e) => e.type === EventType.RUN_FINISHED || e.type === EventType.RUN_ERROR), "retried run end");
    assert.equal(events.some((e) => e.type === EventType.RUN_ERROR), false);
    assert.equal(events.filter((e) => e.type === EventType.TEXT_MESSAGE_CHUNK).map((e) => e.delta).join(""), "retried");
    events.length = 0;
    await handle.send({ text: "/reload" });
    assert.deepEqual(types(events), [EventType.RUN_STARTED, EventType.RUN_FINISHED]);
    assert.equal(events.at(-1).outcome.type, "success");
  } finally {
    await handle.close();
  }
});

test("resume starts pi on the recorded session file and keeps the native id", async () => {
  const h = harness();
  const first = context();
  const handle = await h.open(first.ctx);
  const { nativeId } = handle;
  const resume = handle.resumeData();
  await handle.close();
  const second = context();
  const resumed = await h.adapter.resume({ nativeId, cwd: h.dir, permissionMode: "supervised", resume }, second.ctx, h.env);
  try {
    assert.equal(resumed.nativeId, nativeId);
    const argvs = h.frames().filter((f) => f.argv).map((f) => f.argv);
    assert.equal(argvs.length, 2);
    assert.equal(argvs[1][argvs[1].indexOf("--session") + 1], resume.sessionFile);
    await resumed.send({ text: "hello" });
    await until(() => second.events.some((e) => e.type === EventType.RUN_FINISHED), "resumed run end");
  } finally {
    await resumed.close();
  }
});

test("the runner refuses place openshell for a pi adapter without a sandbox and starts it in the project folder", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const logFile = path.join(ctx.home, "pi.log");
  ctx.env.FAKE_PI_LOG = logFile;
  const adapter = createPiAdapter({ env: ctx.env, stateDir: ctx.home, bin: FAKE_PI });
  const { runner } = makeRunner(ctx, [adapter]);
  await runner.boot();
  try {
    await assert.rejects(runner.start({ project: "demo", harness: "pi", prompt: "hello", place: "openshell" }), /pi owned sessions cannot use place openshell/);
    const started = await runner.start({ project: "demo", harness: "pi", prompt: "hello", place: "folder" });
    assert.match(started.nativeId, /^[0-9a-f-]{36}$/);
    await until(() => { try { return readFileSync(logFile, "utf8").includes('"type":"prompt"'); } catch { return false; } }, "prompt reached pi");
  } finally {
    await runner.stop();
    await fake.close();
  }
});
