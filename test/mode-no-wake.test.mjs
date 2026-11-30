import test from "node:test";
import assert from "node:assert/strict";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

test("/mode on a session that is not live stores the mode and does not resume it", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  const first = makeRunner(ctx, [createFakeAdapter({ harness: "claude" })]).runner;
  await first.boot();
  const { session } = await first.start({ project: "demo", harness: "claude", prompt: "hi", place: "folder" });
  await until(() => first.get(session).status === "idle", "idle");
  await first.stop();
  const adapter = createFakeAdapter({ harness: "claude" });
  const second = makeRunner(ctx, [adapter]).runner;
  await second.boot();
  t.after(() => second.stop());
  assert.deepEqual(await second.setMode(session, "accept-edits"), { status: "changed", permissionMode: "accept-edits" });
  assert.deepEqual(adapter.calls.filter((c) => c.op === "resume" || c.op === "setPermissionMode"), []);
  assert.equal(readOwned(ctx.cfg, session.split("#")[1]).permissionMode, "accept-edits");
  await second.send(session, { text: "next" });
  await until(() => adapter.calls.some((c) => c.op === "resume"), "resume on the next message");
});

test("/mode on a live session still switches it in place", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "claude" });
  const { runner } = makeRunner(ctx, [adapter]);
  await runner.boot();
  t.after(() => runner.stop());
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "hi", place: "folder" });
  await until(() => runner.get(session).status === "idle", "idle");
  await runner.setMode(session, "accept-edits");
  assert.deepEqual(adapter.calls.filter((c) => c.op === "setPermissionMode").map((c) => c.mode), ["accept-edits"]);
});
