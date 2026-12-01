// An fyi direct message never starts a turn on an owned session: idle, it waits for the next input; ended, it stays in the inbox.
import test from "node:test";
import assert from "node:assert/strict";
import { sessionLabel } from "../lib/config.ts";
import { WAKE } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const direct = (label, body, extra = {}) => JSON.stringify({ v: 1, kind: "msg", from: "claude", session: "aaaaaaaaaaaa", to: "codex", toSession: label, ts: new Date().toISOString(), body, ...extra });
const sends = (adapter, text) => adapter.calls.filter((c) => c.op === "send" && c.text.includes(text));

test("an fyi to an idle owned session starts no turn and joins the next input", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "codex" });
  const { runner } = makeRunner(ctx, [adapter], { watch: true });
  await runner.boot();
  try {
    await new Promise((r) => setTimeout(r, 50));
    const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
    await until(() => runner.get(session).status === "idle", "idle");
    fake.inject("ai-collab-demo--to--codex", direct(sessionLabel(nativeId), "FYI: CI is green", { priority: "fyi" }));
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(sends(adapter, "CI is green"), [], "the fyi started a turn on the idle session");
    assert.equal(runner.get(session).status, "idle");
    fake.inject("ai-collab-demo--to--codex", direct(sessionLabel(nativeId), "please rebase"));
    await until(() => sends(adapter, "please rebase").length === 1, "the next direct message runs");
    const [turn] = sends(adapter, "please rebase");
    assert.match(turn.text, /CI is green[\s\S]*please rebase/, "the held fyi runs with the next input, first");
  } finally {
    await runner.stop();
    await fake.close();
  }
});

test("an fyi to an ended owned session does not wake it", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "codex" });
  const { runner, durable } = makeRunner(ctx, [adapter], { watch: true });
  await runner.boot();
  try {
    await new Promise((r) => setTimeout(r, 50));
    const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
    await until(() => runner.get(session).status === "idle", "idle");
    await runner.close(session);
    await until(() => runner.get(session).status === "ended", "ended");
    const ev = fake.inject("ai-collab-demo--to--codex", direct(sessionLabel(nativeId), "FYI: CI is green", { priority: "fyi" }));
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(durable.status(`${WAKE}:${session}:${ev.id}`) ?? null, null, "the fyi woke the ended session");
    assert.deepEqual(sends(adapter, "CI is green"), []);
  } finally {
    await runner.stop();
    await fake.close();
  }
});
