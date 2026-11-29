// Wake injection: a woken session gets its pad before the unread messages of the wake's first turn,
// unless it started with the pad off (docs/roadmap.md stage 3, decision 5).
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sessionLabel } from "../lib/config.ts";
import { updatePad } from "../lib/pad.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const direct = (label, body) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true, ts: new Date().toISOString(), body });

// Starts a session, closes it, writes its pad, and wakes it with one direct message; returns the wake's send text.
async function wakeSend(t, { padOff = false } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const adapter = createFakeAdapter({ harness: "codex" });
  const { runner } = makeRunner(ctx, [adapter], { watch: true });
  await runner.boot();
  t.after(() => runner.stop());
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "first", ...(padOff ? { pad: false } : {}) });
  await until(() => runner.get(session).status === "idle", "idle");
  await runner.close(session);
  await until(() => runner.get(session).status === "ended", "ended");
  const label = sessionLabel(nativeId);
  updatePad({ ...ctx.cfg, peer: "codex", session: label }, { label, sections: { objective: "finish the wake feature", dead_ends: "do not touch delivery" } });
  fake.inject("ai-collab-demo--to--codex", direct(label, "wake up"));
  await until(() => adapter.calls.some((c) => c.op === "send" && c.text.includes("wake up")), "wake send");
  return adapter.calls.find((c) => c.op === "send" && c.text.includes("wake up")).text;
}

test("a wake sends the pad before the unread messages", async (t) => {
  const text = await wakeSend(t);
  assert.match(text, /^\[ai-collab\] Your session pad/);
  assert.match(text, /## Objective\nfinish the wake feature/);
  assert.match(text, /## Dead ends\ndo not touch delivery/);
  assert.match(text, /body="wake up"/, "the unread message still reaches the woken session");
  assert.ok(text.indexOf("## Objective") < text.indexOf("body=\"wake up\""), "the pad comes first");
});

test("a session started with pad false wakes with the messages alone", async (t) => {
  const text = await wakeSend(t, { padOff: true });
  assert.ok(!text.includes("Your session pad"), "the opted-out session gets no pad");
  assert.match(text, /body="wake up"/);
});
