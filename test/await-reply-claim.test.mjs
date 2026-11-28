import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { loadConfig } from "../lib/config.ts";
import { awaitReply } from "../lib/agents.ts";
import { claimInbox, readInbox, reserveDelivery, sendMessage } from "../lib/messaging.ts";

const idleWait = async () => "timeout";

// awaitReply peeks, sees the reply, then claims; a push reservation taken between the two stops the claim before the reply.
test("await_reply never discards messages it claimed without the reply", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", AI_COLLAB_PEERS: "alice,bob,carol" });
  const alice = loadConfig(env);
  const bob = loadConfig(peerEnv(fake, { peer: "bob", AI_COLLAB_PEERS: env.AI_COLLAB_PEERS, AI_COLLAB_STATE_DIR: alice.stateDir }));
  const carol = loadConfig(peerEnv(fake, { peer: "carol", AI_COLLAB_PEERS: env.AI_COLLAB_PEERS, AI_COLLAB_STATE_DIR: alice.stateDir }));

  const asked = await sendMessage(alice, "bob", "question", { expectReply: true });
  await sendMessage(carol, "alice", "unrelated but important");
  const reply = await sendMessage(bob, "alice", "answer", { replyTo: asked.id, state: "reply" });

  // The runner's delivery path reserves the reply for a push right after awaitReply's peek.
  const claim = async (cfg, opts) => {
    const out = await claimInbox(cfg, opts);
    if (opts.commit === false) await reserveDelivery(cfg, [reply.id]);
    return out;
  };
  const got = await awaitReply(alice, asked.id, { awaitSeconds: 0, wait: idleWait, claim });
  const shown = got.status === "replied" ? [got.reply, ...got.messages] : got.messages ?? [];
  const later = await readInbox(alice, { receipts: false });
  const bodies = [...shown, ...later].map((m) => m.body);
  assert.ok(bodies.includes("unrelated but important"), `carol's message was claimed and dropped; awaitReply=${got.status}, later=${JSON.stringify(bodies)}`);
});
