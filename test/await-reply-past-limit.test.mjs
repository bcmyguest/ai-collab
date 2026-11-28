import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { loadConfig } from "../lib/config.ts";
import { awaitReply } from "../lib/agents.ts";
import { MAX_PER_CLAIM, sendMessage } from "../lib/messaging.ts";

const idleWait = async () => "timeout";

// awaitReply peeks with the default claim limit, so a reply behind MAX_PER_CLAIM unread messages stays invisible.
test("await_reply finds a reply that arrived behind a full claim of other unread messages", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", AI_COLLAB_PEERS: "alice,bob,carol" });
  const alice = loadConfig(env);
  const bob = loadConfig(peerEnv(fake, { peer: "bob", AI_COLLAB_PEERS: env.AI_COLLAB_PEERS, AI_COLLAB_STATE_DIR: alice.stateDir }));
  const carol = loadConfig(peerEnv(fake, { peer: "carol", AI_COLLAB_PEERS: env.AI_COLLAB_PEERS, AI_COLLAB_STATE_DIR: alice.stateDir }));

  const asked = await sendMessage(alice, "bob", "question", { expectReply: true });
  for (let i = 0; i < MAX_PER_CLAIM; i++) await sendMessage(carol, "alice", `status ${i}`);
  await sendMessage(bob, "alice", "answer", { replyTo: asked.id, state: "reply" });

  const got = await awaitReply(alice, asked.id, { awaitSeconds: 1, wait: idleWait });
  assert.equal(got.status, "replied");
});
