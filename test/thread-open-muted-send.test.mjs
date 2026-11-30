// The open session always receives a thread channel post, once (docs/threads.md "Thread view"): a member that muted
// the thread still gets the post the operator sends while reading it, a listening member never gets a second copy,
// and a post sent from the thread view (target all) reaches only the listeners.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, sessionLabel, threadTopic } from "../lib/config.ts";
import { parseEnvelope } from "../lib/messaging.ts";
import { writeState } from "../lib/state.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const THREAD = "th_00000000000000a1";

test("a channel post reaches the open muted session once, a listening session once, and a muted one not at all from the thread view", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "ai-collab-muted-root-");
  const xdg = tempDir(t, "ai-collab-muted-xdg-");
  const env = { ...peerEnv(fake, { peer: "operator", AI_COLLAB_PEERS: "claude,codex" }), XDG_CONFIG_HOME: xdg };
  mkdirSync(path.join(xdg, "ai-collab"), { recursive: true });
  writeFileSync(path.join(xdg, "ai-collab", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const cfg = loadConfig(env);
  const lead = "claude#" + sessionLabel("muted-lead");
  const muted = "codex#" + sessionLabel("muted-member");
  for (const [address, sessionId, harness] of [[lead, "muted-lead", "claude"], [muted, "muted-member", "codex"]]) {
    writeState(path.join(cfg.stateDir, "demo", "registry", address + ".json"), { id: address, sessionId, cwd: root, harness, seenAt: Date.now() });
  }
  const thread = { id: THREAD, project: "demo", title: "Post merge", sessions: [lead, muted], leadSession: lead };
  const store = {
    list: async () => [thread], get: async () => thread, update: async () => thread, sync: async () => ({}),
    create: async () => thread, moveSession: async () => thread, attachPr: async () => thread, detachPr: async () => thread,
    channel: async () => ({
      thread: { id: THREAD, project: "demo", title: "Post merge", leadSession: lead },
      sessions: [{ session: lead, member: true, listening: null }, { session: muted, member: true, listening: false }],
    }),
    setListening: async () => ({}), messages: async () => ({ events: [], more: false }), listeners: async () => [],
  };
  const ui = createUi({ cfg, env, threadClient: () => store, control: async () => ({ status: "requested" }), hasDraft: async () => false });
  t.after(() => ui.close());
  const send = (body) => ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", ...body }),
  }), "send");
  const copies = (address, body) => fake.state.publishes.filter((p) => {
    const envelope = parseEnvelope(p.message);
    return envelope?.kind === "msg" && envelope.channel && envelope.toSession === address.split("#")[1] && envelope.body === body;
  });

  // Reading the muted member: the channel skips it, the open-session rule delivers one copy with the post's id.
  const answer = await send({ target: muted, thread: THREAD, channel: true, body: "Review the merge" });
  assert.equal(answer.status, 201);
  assert.equal((await answer.json()).detail, `Thread: 1 listening · To ${muted}`);
  assert.equal(copies(muted, "Review the merge").length, 1, "the muted open session gets the post exactly once");
  const copy = parseEnvelope(copies(muted, "Review the merge")[0].message);
  assert.equal(copy.threadId, THREAD);
  assert.equal(copy.operatorThread, true, "the copy answers like a direct operator message");
  assert.ok(copy.channel, "the copy names the thread post it repeats");
  assert.equal(copies(lead, "Review the merge").length, 1, "the listening member still gets one channel copy");
  assert.equal(fake.state.publishes.filter(p => p.topic === threadTopic("demo", THREAD)).length, 1, "the post itself rides the thread topic once");

  // Reading the listening member: the channel copy already reached it; the rule adds no second one.
  assert.equal((await send({ target: lead, thread: THREAD, channel: true, body: "Green, landing now" })).status, 201);
  assert.equal(copies(lead, "Green, landing now").length, 1, "the open listening session gets the post once, not twice");

  // The thread view posts with no session open: only listeners are reached, the muted member is not.
  assert.equal((await send({ target: "all", thread: THREAD, channel: true, body: "Anyone still listening?" })).status, 201);
  assert.equal(copies(lead, "Anyone still listening?").length, 1);
  assert.equal(copies(muted, "Anyone still listening?").length, 0, "a muted member stays muted when no session is open");
});
