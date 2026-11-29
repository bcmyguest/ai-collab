// A prompt the operator types at the terminal answers the session's open phone questions, so the AFK Stop hold ends.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { WAKE_PROMPT } from "../lib/mode.ts";
import { askQuestion, openQuestions } from "../lib/questions.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const HOOK = fileURLToPath(new URL("../scripts/ai-collab-hook.mjs", import.meta.url));

function runHook(input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, "--host", "claude"], { env, stdio: ["pipe", "pipe", "ignore"] });
    child.on("close", resolve);
    child.stdin.end(JSON.stringify(input));
  });
}

test("a typed terminal prompt closes the session's open questions; a wake prompt leaves them open", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const id = "terminal-answer-session";
  const env = peerEnv(fake, { peer: "claude", AI_COLLAB_POLL_INTERVAL_MS: "0" });
  const cfg = loadConfig({ ...env, AI_COLLAB_SESSION: sessionLabel(id) });
  await askQuestion(cfg, "Approve the patch?", { seconds: 0, important: true });
  assert.equal(openQuestions(cfg).length, 1);
  const prompt = (text) => runHook({ hook_event_name: "UserPromptSubmit", session_id: id, cwd: "/tmp", prompt: text }, env);
  await prompt(WAKE_PROMPT);
  assert.equal(openQuestions(cfg).length, 1, "a wake prompt is not an operator answer");
  await prompt("Approved");
  assert.deepEqual(openQuestions(cfg), [], "the typed prompt answered the question");
});
