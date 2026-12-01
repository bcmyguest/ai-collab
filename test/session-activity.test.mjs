import assert from "node:assert/strict";
import test from "node:test";
import { publishActivity } from "../lib/activity.ts";
import { runCli } from "../lib/cli.ts";
import { loadConfig } from "../lib/config.ts";
import { sendMessage } from "../lib/messaging.ts";
import { formatActivity, sessionActivity } from "../lib/session-activity.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";

const BOB = "0000000000000001";

async function bus(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", AI_COLLAB_ACTIVITY: "on" });
  const bob = { ...loadConfig(peerEnv(fake, { peer: "bob", AI_COLLAB_ACTIVITY: "on" })), session: BOB };
  const carol = { ...loadConfig(peerEnv(fake, { peer: "carol", AI_COLLAB_ACTIVITY: "on" })), session: "0000000000000003" };
  return { fake, env, bob, carol };
}

function io(env) {
  const out = [];
  const err = [];
  return { out, err, io: { env, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } } };
}

test("sessionActivity keeps one session's steps, merges streamed chunks and unwraps text results", async (t) => {
  const { env, bob, carol } = await bus(t);
  await publishActivity(bob, "opencode", [
    { type: "prompt", input: "fix the tests" },
    { type: "text", output: "Looking ", callId: "m1" },
    { type: "text", output: "at conftest.", callId: "m1" },
    { type: "tool_call", tool: "shell", input: { command: "pytest -q" }, callId: "c1" },
    { type: "tool_result", tool: "shell", output: JSON.stringify([{ type: "text", text: "3 passed" }]), callId: "c1" },
    { type: "tool_result", tool: "shell", output: `${JSON.stringify([{ type: "text", text: "a\nb\\c" }]).slice(0, -5)}…[truncated 99 bytes]`, callId: "c2" },
  ]);
  await publishActivity(carol, "codex", [{ type: "prompt", input: "carol's prompt" }]);
  await sendMessage(bob, "all", "chat is not activity");

  const lines = await sessionActivity(loadConfig(env), `bob#${BOB}`);
  assert.deepEqual(lines.map((l) => [l.type, l.tool, l.text]), [
    ["prompt", undefined, "fix the tests"],
    ["text", undefined, "Looking at conftest."],
    ["tool_call", "shell", JSON.stringify({ command: "pytest -q" }, null, 2)],
    ["tool_result", "shell", "3 passed"],
    ["tool_result", "shell", "a\nb…[truncated 99 bytes]"],
  ]);
  assert.match(formatActivity(lines[2]), /^\d\d:\d\d:\d\d tool_call {3}shell \{ "command": "pytest -q" \}$/);
  assert.match(formatActivity(lines[3]), /^\d\d:\d\d:\d\d tool_result shell 3 passed$/);
  assert.deepEqual(await sessionActivity(loadConfig(env), `bob#${BOB}`, { since: lines.at(-1).id }), [], "a cursor at the last step returns nothing new");
});

test("ai-collab activity prints the last N steps and rejects a bare peer", async (t) => {
  const { env, bob } = await bus(t);
  await publishActivity(bob, "opencode", [1, 2, 3].map((n) => ({ type: "prompt", input: `step ${n}` })));

  const shown = io(env);
  assert.equal(await runCli(["activity", `bob#${BOB}`, "--limit", "2"], shown.io), 0, shown.err.join(""));
  assert.deepEqual(shown.out.join("").trim().split("\n").map((l) => l.replace(/^\S+ /, "")), ["prompt      step 2", "prompt      step 3"]);

  const empty = io(env);
  assert.equal(await runCli(["activity", "bob#00000000000000ff"], empty.io), 0);
  assert.match(empty.out.join(""), /no activity from bob#00000000000000ff/);

  for (const argv of [["activity", "bob"], ["activity", `bob#${BOB}`, "--limit", "0"], ["activity"]]) {
    const bad = io(env);
    assert.equal(await runCli(argv, bad.io), 1, argv.join(" "));
    assert.match(bad.err.join(""), /usage: activity <peer#session>/);
  }
});
