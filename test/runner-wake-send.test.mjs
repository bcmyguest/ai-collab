// Regression: send() to an owned session during a wake queues input on the record's finished session workflow; it is lost.
import test from "node:test";
import assert from "node:assert/strict";
import { sessionLabel } from "../lib/config.ts";
import { WAKE } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const direct = (label, body) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true, ts: new Date().toISOString(), body });

test("input sent to a woken session is either refused or reaches the harness", async () => {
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
    const ev = fake.inject("ai-collab-demo--to--codex", direct(sessionLabel(nativeId), "hang please"));
    const wakeId = `${WAKE}:${session}:${ev.id}`;
    await until(() => runner.get(session).status === "running" && runner.get(session).run, "wake running");
    let reply;
    try { reply = await runner.send(session, { text: "follow-up from the operator" }); } catch (error) { reply = { refused: error.message }; }
    await runner.interrupt(session);
    await until(() => durable.status(wakeId)?.status === "SUCCESS", "wake done");
    await new Promise((r) => setTimeout(r, 200));
    const delivered = adapter.calls.some((c) => c.op === "send" && c.text.includes("follow-up from the operator"));
    assert.ok(reply.refused || delivered, `send() answered ${JSON.stringify(reply)} but the input never reached the harness; status now ${runner.get(session).status}`);
  } finally {
    await runner.stop();
    await fake.close();
  }
});
