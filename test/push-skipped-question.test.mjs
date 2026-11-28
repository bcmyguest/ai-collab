import assert from "node:assert/strict";
import { test } from "node:test";
import { broadcastTopic, loadConfig } from "../lib/config.ts";
import { askQuestion } from "../lib/questions.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// docs/phone-ui.md "Push notifications": an item notifies only while it is still pending; Skip closes an ask_question.
test("an ask_question the operator skipped sends no push when the server loads it from history", async (t) => {
  const ntfy = await startFakeNtfy();
  t.after(() => ntfy.close());
  const env = peerEnv(ntfy, { peer: "alice" });
  const bob = { ...loadConfig(peerEnv(ntfy, { peer: "bob" })), session: "0000000000000001" };
  const skipped = await askQuestion(bob, "Skipped while the UI was down?", { seconds: 0 });
  ntfy.inject(broadcastTopic("demo"), JSON.stringify({ v: 1, kind: "approval-end", from: "operator", id: skipped.id, reason: "skipped" }));
  const answered = await askQuestion(bob, "Answered while the UI was down?", { seconds: 0 });
  ntfy.inject(broadcastTopic("demo"), `reply ${answered.id} yes`);
  await askQuestion(bob, "Still open?", { seconds: 0 });

  const sent = [];
  const ui = createUi({ cfg: loadConfig(env), env, push: { notify: async (key, payload) => { sent.push(payload.body); return {}; } } });
  t.after(() => ui.close());
  await until(() => sent.includes("Still open?"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(sent, ["Still open?"]);
});
