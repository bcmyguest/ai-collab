// Regression: each push number of a Claude expect-reply message rechecks against its own snapshot, so attempts 2 to 5 are pushed.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { appendFileSync, writeFileSync } from "node:fs";
import { openDurable } from "../lib/durable.ts";
import { claudeConfirmedSince } from "../lib/claude-socket.ts";
import { deliveryWorkflow } from "../runner/delivery.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("an unanswered expect-reply message to Claude gets attempts 2 to 5 pushed", async () => {
  const dir = tempDir({ after }, "ai-collab-bug-redeliver-");
  const transcript = path.join(dir, "t.jsonl");
  writeFileSync(transcript, "{}\n");
  const SESSION = { id: "claude#abc", harness: "claude", sessionId: "s1", online: true, peer: "claude", session: "abc" };
  const pushes = [];
  // The real harness: an admitted push shows in the transcript as a queue-operation enqueue line.
  const land = (text) => appendFileSync(transcript, JSON.stringify({ type: "queue-operation", operation: "enqueue", content: `<cross-session-message from-name="ai-collab">id=m1 ${text}</cross-session-message>` }) + "\n");
  const deps = {
    now: () => Date.now(),
    scfgOf: () => ({ project: "demo", peer: "claude", session: "abc" }),
    sessionOf: () => SESSION,
    ready: async () => true,
    reserve: async (scfg, ids) => ({ owned: ids, busy: false }),
    release: async () => {},
    markDelivered: async () => {},
    snapshot: async () => ({ transcript, fromSize: Buffer.byteLength("{}\n") }),
    push: async (s, { text }) => { pushes.push(text); land(text); return { status: "delivered" }; },
    awaitConfirm: async () => true,
    confirmedSince: (s, ids, snap) => claudeConfirmedSince(snap, ids),
    waitConfirmed: async () => false,
    acked: async () => false,
    textFor: (scfg, m, attempt) => `attempt ${attempt}`,
    backoffMs: () => 5, redeliverMs: 20, readyPollMs: 5,
  };
  const durable = openDurable(path.join(dir, "runner.db"));
  durable.register("delivery", deliveryWorkflow(deps));
  const output = await durable.startWorkflowOnce("delivery", "delivery:claude#abc:m1", { project: "demo", address: SESSION.id, message: { id: "m1", from: "operator", body: "hi", expectReply: true } });
  await durable.close();
  assert.deepEqual(output, { status: "dropped", pushes: 5 });
  assert.deepEqual(pushes, ["attempt 1", "attempt 2", "attempt 3", "attempt 4", "attempt 5"]);
});
