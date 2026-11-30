// Reading a thread's channel posts (docs/threads.md "Thread view"): POST /api/thread op messages answers the bus
// page as chat message rows, oldest first, and /api/events?thread=<id> streams the same posts as the snapshot's feed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, threadTopic } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const THREAD = "th_00000000000000a1";
const OTHER = "th_00000000000000b2";

/** One channel post event as the bus page returns it: the envelope travels in message, time is epoch seconds. */
function post(id, from, session, body, extra = {}) {
  const envelope = { v: 1, kind: "msg", from, ...(session ? { session } : {}), to: `thread:${THREAD}`, ts: "2026-11-27T12:00:00.000Z", body, threadId: THREAD, ...extra };
  return { id, time: 1700000000 + Number(id), topic: threadTopic("demo", THREAD), message: JSON.stringify(envelope) };
}

/** A thread store in memory: two threads, a recorded messages() page, and the channel fan-out parts. */
function storeWithPosts(events) {
  const calls = [];
  const threads = { [THREAD]: { id: THREAD, project: "demo", title: "Post merge", sessions: [] }, [OTHER]: { id: OTHER, project: "demo", title: "Other", sessions: [] } };
  const find = (id) => {
    if (!threads[id]) throw Object.assign(new Error("Unknown thread"), { status: 404 });
    return threads[id];
  };
  return {
    calls,
    list: async () => Object.values(threads), get: async (id) => find(id), update: async (id) => find(id), sync: async () => ({}),
    create: async () => threads[THREAD], moveSession: async (id) => find(id), attachPr: async (id) => find(id), detachPr: async (id) => find(id),
    channel: async (id) => ({ thread: { ...find(id), leadSession: null }, sessions: [] }),
    setListening: async () => ({}), listeners: async () => [],
    messages: async (id, options = {}) => { calls.push([id, options]); find(id); return { events, more: true }; },
  };
}

test("op messages answers the thread's posts as chat rows, oldest first, and forwards since and limit", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "ai-collab-thread-posts-root-");
  const xdg = tempDir(t, "ai-collab-thread-posts-xdg-");
  const env = { ...peerEnv(fake, { peer: "operator" }), XDG_CONFIG_HOME: xdg };
  mkdirSync(path.join(xdg, "ai-collab"), { recursive: true });
  writeFileSync(path.join(xdg, "ai-collab", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const events = [
    post("10", "operator", null, "Merge once the build is green"),
    { id: "11", time: 1700000011, topic: threadTopic("demo", THREAD), message: JSON.stringify({ v: 1, kind: "status", from: "claude", event: "start" }) },
    post("12", "claude", "28d7fa48c0ffee01", "Rebased, waiting on CI"),
    post("13", "operator", null, "Signed off", { by: "octocat" }),
  ];
  const store = storeWithPosts(events);
  const ui = createUi({ cfg: loadConfig(env), env, threadClient: () => store });
  t.after(() => ui.close());
  const post_ = (body) => ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", ...body }),
  }), "thread");

  const answer = await post_({ op: "messages", thread: THREAD });
  assert.equal(answer.status, 200);
  const page = await answer.json();
  assert.equal(page.thread, THREAD);
  assert.equal(page.title, "Post merge");
  assert.equal(page.more, true);
  // The status envelope is not a post; the three msg rows come back in the page's order, oldest first.
  assert.deepEqual(page.messages.map(m => [m.id, m.from, m.to, m.body]), [
    ["10", "operator", "all", "Merge once the build is green"],
    ["12", "claude#28d7fa48c0ffee01", "all", "Rebased, waiting on CI"],
    ["13", "operator", "all", "Signed off"],
  ]);
  assert.deepEqual(page.messages.map(m => m.kind), ["Message", "Message", "Message"]);
  assert.deepEqual(page.messages.map(m => m.time), [1700000010, 1700000012, 1700000013]);
  assert.equal(page.messages[2].by, "octocat", "a signed-in family member keeps their name");
  assert.equal("by" in page.messages[0], false, "an anonymous operator post carries no by");

  assert.deepEqual((await post_({ op: "messages", thread: THREAD, since: "10", limit: 2 })).status, 200);
  assert.deepEqual(store.calls.at(-1), [THREAD, { since: "10", limit: 2 }], "since and limit reach the bus page");

  assert.equal((await post_({ op: "messages", thread: "th_bogus" })).status, 400);
  assert.equal((await post_({ op: "messages", thread: OTHER })).status, 200, "another thread of the project answers with its own page");
});

test("the stream of a thread selection answers with the thread's posts as the feed", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "ai-collab-thread-feed-root-");
  const xdg = tempDir(t, "ai-collab-thread-feed-xdg-");
  const env = { ...peerEnv(fake, { peer: "operator" }), XDG_CONFIG_HOME: xdg };
  mkdirSync(path.join(xdg, "ai-collab"), { recursive: true });
  writeFileSync(path.join(xdg, "ai-collab", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const store = storeWithPosts([]);
  const ui = createUi({ cfg: loadConfig(env), env, threadClient: () => store });
  t.after(() => ui.close());
  await ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }),
  }), "thread"); // one op lands the cached thread list the snapshot carries
  fake.inject(threadTopic("demo", THREAD), JSON.stringify({ v: 1, kind: "msg", from: "operator", to: `thread:${THREAD}`, ts: "2026-11-27T12:00:00.000Z", body: "Merge once the build is green", threadId: THREAD }));
  fake.inject(threadTopic("demo", THREAD), JSON.stringify({ v: 1, kind: "msg", from: "claude", session: "28d7fa48c0ffee01", to: `thread:${THREAD}`, ts: "2026-11-27T12:01:00.000Z", body: "Rebased, waiting on CI", threadId: THREAD }));
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const state = await firstUpdate(ui.events(new Request(`${base}/api/events?project=demo&thread=${THREAD}`, { signal: ctrl.signal })), "state");
  assert.deepEqual(state.messages.map(m => [m.from, m.to, m.body]), [
    ["operator", "all", "Merge once the build is green"],
    ["claude#28d7fa48c0ffee01", "all", "Rebased, waiting on CI"],
  ]);
  assert.equal(state.threads.find(thread => thread.id === THREAD).title, "Post merge");
});
