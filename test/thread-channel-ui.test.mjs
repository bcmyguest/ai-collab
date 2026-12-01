// Thread channels through the UI server (docs/threads.md "Thread channels"): a post wakes every recipient, ended sessions
// get nothing, and a thread session's chat shows every post whatever its listening.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { inboxTopic, loadConfig, sessionLabel, threadTopic } from "../lib/config.ts";
import { parseEnvelope, sendMessage } from "../lib/messaging.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const THREAD = "th_00000000000000c1";

async function stateWhere(ui, query, check, signal) {
  const response = ui.events(new Request(`${base}/api/events?${query}`, { signal }));
  for await (const { event, data } of sse(response)) {
    if (event === "problem") throw new Error(data.error);
    if (event === "state" && check(data)) return data;
  }
  throw new Error("stream ended");
}

/** A thread store in memory with the channel methods; settings keyed "thread session". */
function memoryChannel(thread) {
  const settings = new Map();
  return {
    list: async () => [thread], sync: async () => ({}), get: async () => thread, create: async () => thread, update: async () => thread,
    moveSession: async () => thread, attachPr: async () => thread, detachPr: async () => thread,
    channel: async () => ({
      thread: { id: thread.id, project: thread.project, title: thread.title, leadSession: thread.leadSession },
      sessions: thread.sessions.map(session => ({ session, member: true, listening: settings.get(thread.id + " " + session) ?? null })),
    }),
    setListening: async (id, session, on) => { settings.set(id + " " + session, on); return { thread: id, session, listening: on }; },
    messages: async () => ({ events: [], more: false }),
    listeners: async () => [...settings].map(([key, listening]) => ({ thread: key.split(" ")[0], session: key.split(" ")[1], listening })),
  };
}

/** Three offline sessions in one thread: lead and peer in a live folder, ended in a deleted worktree. */
async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "ai-collab-channel-ui-");
  const folder = path.join(home, "app");
  mkdirSync(folder);
  const env = peer => ({ ...peerEnv(fake, { peer, stateDir: path.join(home, "state"), AI_COLLAB_PEERS: "claude,cursor,codex" }), HOME: home });
  const register = async (peer, id, cwd) => {
    const cfg = { ...loadConfig(env(peer)), session: sessionLabel(id) };
    await recordSession(cfg, { id, cwd, harness: peer, event: "SessionEnd" });
    return { cfg, address: `${peer}#${cfg.session}` };
  };
  const lead = await register("claude", "lead-1", folder);
  const peer = await register("cursor", "peer-2", folder);
  const ended = await register("codex", "ended-3", path.join(home, ".claude", "worktrees", "deleted"));
  const operator = loadConfig(env("operator"));
  const thread = { id: THREAD, project: operator.project, title: "Channel", sessions: [lead.address, peer.address, ended.address], leadSession: lead.address };
  const client = memoryChannel(thread);
  const wakes = [];
  const ui = createUi({ cfg: operator, env: env("operator"), threadClient: () => client, start: async () => ({ status: "starting" }),
    control: async (action, session) => { wakes.push([action, session.id]); return { status: "woken" }; } });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const post = (body, target = lead.address) => ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ target, body, thread: THREAD, channel: true }),
  }), "send").then(r => r.json());
  return { fake, ui, ctrl, client, operator, lead, peer, ended, wakes, post };
}

test("a UI thread post wakes every recipient, and an ended session gets no copy and no wake", async (t) => {
  const { fake, ui, ctrl, operator, lead, peer, ended, wakes, post } = await setup(t);
  await stateWhere(ui, `project=${operator.project}`, d => d.threads?.length === 1, ctrl.signal);
  const result = await post("Ship it today");
  assert.equal(result.detail, "Thread: 2 listening");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(wakes, [["wake", lead.address], ["wake", peer.address]]);
  const copies = fake.state.publishes.flatMap(p => {
    const m = parseEnvelope(p.message);
    return m?.body === "Ship it today" ? [[p.topic, m.toSession]] : [];
  });
  assert.deepEqual(copies, [
    [threadTopic(operator.project, THREAD), undefined],
    [inboxTopic(operator.project, "claude"), lead.cfg.session],
    [inboxTopic(operator.project, "cursor"), peer.cfg.session],
  ]);
  assert.ok(!copies.some(([topic]) => topic === inboxTopic(operator.project, "codex")), `${ended.address} is ended`);
});

test("a thread session's chat is its direct messages only: no thread post, no copy of one", async (t) => {
  const { ui, ctrl, client, operator, lead, peer, post } = await setup(t);
  await stateWhere(ui, `project=${operator.project}`, d => d.threads?.length === 1, ctrl.signal);
  await client.setListening(THREAD, lead.address, false);
  await post("Operator to the thread", peer.address);
  await sendMessage(peer.cfg, `thread:${THREAD}`, "Peer to the thread", { client, sessions: [{ id: lead.address }, { id: peer.address }] });
  // A direct message from the session's own chat: no thread id, so the thread's history never holds it.
  const direct = await ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ target: lead.address, body: "Operator to the lead" }),
  }), "send");
  assert.equal(direct.status, 201);
  const query = `project=${operator.project}&harness=claude&session=${encodeURIComponent(lead.address)}`;
  const data = await stateWhere(ui, query, d => d.messages?.some(m => m.body === "Operator to the lead"), ctrl.signal);
  assert.deepEqual(data.messages.filter(m => m.body.endsWith("to the thread")), [], "the muted lead's chat holds no thread post");
  assert.ok(data.messages.every(m => m.scope !== "thread"));
  // The listening peer got a copy of the operator post; that copy belongs to the thread view, not to its direct chat.
  const peerView = await stateWhere(ui, `project=${operator.project}&harness=cursor&session=${encodeURIComponent(peer.address)}`,
    d => d.agents?.some(agent => agent.id === peer.address), ctrl.signal);
  assert.deepEqual(peerView.messages.filter(m => m.body.endsWith("to the thread")), []);
  assert.ok(!peerView.messages.some(m => m.body === "Operator to the lead"), "another session's direct message stays out");
});
