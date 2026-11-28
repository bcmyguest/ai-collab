// Regression: a direct message that lands while an owned session closes is queued as input on a workflow past its loop; it never runs or wakes.
import test from "node:test";
import assert from "node:assert/strict";
import { sessionLabel } from "../lib/config.ts";
import { WAKE } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { wrapOpen } from "./helpers/fake-adapter-hooks.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const direct = (label, body) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true, ts: new Date().toISOString(), body });

test("a direct message during close either runs or wakes the session afterwards", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const base = createFakeAdapter({ harness: "codex" });
  let closing = false;
  // The harness takes 300 ms to close, as a Codex thread unload does.
  const adapter = wrapOpen(base, async (options, context, open) => {
    const handle = await open(options, context);
    return { ...handle, close: async () => { closing = true; await new Promise((r) => setTimeout(r, 300)); return handle.close(); } };
  });
  const { runner, durable } = makeRunner(ctx, [adapter], { watch: true });
  await runner.boot();
  try {
    await new Promise((r) => setTimeout(r, 50));
    const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "first" });
    await until(() => runner.get(session).status === "idle", "idle");
    const closed = runner.close(session);
    await until(() => closing, "close in progress");
    assert.notEqual(runner.get(session).status, "ended", "the record is not ended yet");
    const ev = fake.inject("ai-collab-demo--to--codex", direct(sessionLabel(nativeId), "late direct message"));
    await closed;
    await until(() => runner.get(session).status === "ended", "ended");
    await new Promise((r) => setTimeout(r, 500));
    const ran = base.calls.some((c) => c.op === "send" && c.text.includes("late direct message"));
    const woke = Boolean(durable.status(`${WAKE}:${session}:${ev.id}`));
    assert.ok(ran || woke, "the direct message was queued on the closing workflow and dropped: no run, no wake");
  } finally {
    await runner.stop();
    await fake.close();
  }
});
