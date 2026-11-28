// Model-based test of message routing: direct, bare-peer, project-chat, phone and thread-channel posts against claimInbox,
// with capped and concurrent claims, peeks and dispatcher pushes (reserve, then mark delivered or release).
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import fc from "fast-check";
import { loadConfig, broadcastTopic } from "../lib/config.ts";
import { RESERVE_MS, claimInbox, parseEnvelope, sendMessage, reserveDelivery, markDelivered, releaseDelivery } from "../lib/messaging.ts";
import { direct } from "../lib/deliver-push.ts";
import { sendToThread } from "../lib/thread-channels.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NUM_RUNS = Number(process.env.FC_RUNS ?? 100);
const SEED = process.env.FC_SEED ? { seed: Number(process.env.FC_SEED) } : {};
const THREAD = "th_00000000000000aa";
const label = (n) => String(n).padStart(16, "0");
// Agent sessions: two of claude, one of codex; parent marks a subagent for thread roles.
const SESSIONS = [
  { peer: "claude", session: label(1) },
  { peer: "claude", session: label(2), parent: `claude#${label(1)}` },
  { peer: "codex", session: label(3) },
];
// Readers: each session plus the two peer inboxes (a claim with no session).
const READERS = [...SESSIONS, { peer: "claude", session: "" }, { peer: "codex", session: "" }];
const addr = (r) => (r.session ? `${r.peer}#${r.session}` : r.peer);
const SENDERS = [{ peer: "operator", session: "" }, ...SESSIONS];
// Body tokens; tokenMentions is the model's own reading of whether a token mentions a reader.
const TOKENS = [
  "hi", "@claude", "@claude.", "@claude,", "@codex", `@claude#${label(1)}`, `@claude#${label(2)}/run1`, `@codex#${label(3)}`,
  "x@claude", "@claude:opus", "@claudex", `(@claude#${label(2)})`,
  `@codex#${label(3)}x`, "@claude#0000000a",
];

/** Model: does a token name reader r (session or harness)? Independent of lib/messaging.ts mentionsAgent. */
function tokenMentions(tok, r) {
  let t = tok.replace(/^\(/, "").replace(/[).,]+$/, "");
  if (!t.startsWith("@")) return false;
  t = t.slice(1);
  if (t === r.peer) return true;
  if (!r.session) return false;
  const a = addr(r);
  return t === a || t.startsWith(`${a}/`);
}
const mentions = (body, r) => body.split(" ").some((tok) => tokenMentions(tok, r));
const fullMention = (body, a) => body.split(" ").some((tok) => {
  const t = tok.replace(/^\(/, "").replace(/[).,]+$/, "");
  return t === `@${a}` || t.startsWith(`@${a}/`);
});
// Same peer: a session never takes its own message; a peer inbox never takes its own peer's message.
const isSelf = (sender, r) => sender.peer === r.peer && (!sender.session || !r.session || sender.session === r.session);

/** Expected recipients (reader indices) of one send, per docs/messaging.md "Who a broadcast wakes" and docs/threads.md. */
function expectedReaders(cmd, channel) {
  const out = [];
  READERS.forEach((r, i) => {
    switch (cmd.kind) {
      case "dm": if (addr(r) === cmd.to && !isSelf(cmd.sender, r)) out.push(i); break;
      case "bare": if (r.peer === cmd.to && !isSelf(cmd.sender, r)) out.push(i); break;
      case "chat": if (!isSelf(cmd.sender, r) && (!r.session || mentions(cmd.body, r))) out.push(i); break;
      case "phone": if (!r.session || mentions(cmd.body, r)) out.push(i); break;
      case "thread": {
        if (!r.session || addr(r) === addr(cmd.sender)) break;
        const row = channel.sessions.find((s) => s.session === addr(r));
        const member = row?.member ?? false;
        const listening = row ? row.listening : null;
        const mentioned = member || listening !== null ? mentions(cmd.body, r) : fullMention(cmd.body, addr(r));
        const role = r.parent ? "subagent" : "cooperative";
        const listens = listening === true || listening === false ? listening : role === "cooperative" && member;
        if (mentioned || listens) out.push(i);
        break;
      }
    }
  });
  return out;
}

const body = fc.array(fc.constantFrom(...TOKENS), { minLength: 1, maxLength: 3 }).map((t) => t.join(" "));
const sender = fc.constantFrom(...SENDERS);
const reader = fc.nat(READERS.length - 1);
const commandArb = fc.oneof(
  fc.record({ kind: fc.constant("dm"), sender, to: fc.constantFrom(...SESSIONS.map(addr)), body }),
  fc.record({ kind: fc.constant("bare"), sender, to: fc.constantFrom("claude", "codex"), body }),
  fc.record({ kind: fc.constant("chat"), sender, body, reply: fc.boolean() }),
  fc.record({ kind: fc.constant("phone"), body }),
  fc.record({ kind: fc.constant("thread"), sender, body, reply: fc.boolean() }),
  fc.record({ kind: fc.constant("claim"), reader, limit: fc.integer({ min: 1, max: 3 }) }),
  fc.record({ kind: fc.constant("claim2"), reader, limit: fc.integer({ min: 1, max: 3 }) }),
  fc.record({ kind: fc.constant("peek"), reader }),
  fc.record({ kind: fc.constant("pump"), reader }),
  fc.record({ kind: fc.constant("settle"), outcome: fc.constantFrom("ok", "fail", "crash") }),
  fc.record({ kind: fc.constant("tick") }),
  fc.record({ kind: fc.constant("restartRunner") }),
);
// Thread membership: each session's row (member, listening) or none.
const rowArb = fc.option(fc.record({ member: fc.boolean(), listening: fc.constantFrom(null, true, false) }), { nil: undefined });

let runs = 0;
async function runScenario(fake, root, rows, cmds) {
  // A fresh project per run: the bus is shared, and a first claim looks back an hour.
  runs += 1;
  const stateDir = path.join(root, `s${runs}`);
  const env = { ...peerEnv(fake, { peer: "operator", stateDir, AI_COLLAB_PEERS: "claude,codex" }), AI_COLLAB_PROJECT: `route${runs}`, AI_COLLAB_POLL_INTERVAL_MS: "0" };
  const base = loadConfig(env);
  const cfgOf = (r) => ({ ...base, peer: r.peer, session: r.session });
  const channel = {
    thread: { id: THREAD, project: base.project, title: "t", leadSession: null },
    sessions: SESSIONS.flatMap((s, i) => (rows[i] ? [{ session: addr(s), ...rows[i] }] : [])),
  };
  const client = { channel: async () => channel };
  const registry = SESSIONS.map((s) => ({ id: addr(s), ...(s.parent ? { parent: s.parent } : {}) }));
  const expected = READERS.map(() => new Map()); // reader -> id -> label of the send
  const got = READERS.map(() => []);
  const sentIds = new Map(); // id -> send description
  const trace = [];
  // Virtual clock for claims and reservations; tick moves it past a reservation's expiry.
  let clock = Date.now();
  // The runner pump: one in-memory peek lane, the ids it started deliveries for, and pushes in flight.
  let lane = { lane: "live", cursors: new Map() };
  let started = new Set();
  const inflight = [];
  const replyOf = new Map(); // id -> the replyTo the sender set
  const threadOf = new Set(); // ids of thread copies
  const note = (r, msgs, how) => {
    for (const m of msgs) {
      got[r].push(m.id);
      assert.equal(m.replyTo, replyOf.get(m.id), `${m.id} lost its reply_to\n${trace.join("\n")}`);
      assert.equal(m.thread, threadOf.has(m.id) ? THREAD : undefined, `${m.id} thread field\n${trace.join("\n")}`);
    }
    if (msgs.length) trace.push(`${how} ${addr(READERS[r])} <- ${msgs.map((m) => m.id).join(",")}`);
  };
  let lastChat = "";
  for (const cmd of cmds) {
    switch (cmd.kind) {
      case "dm": case "bare": case "chat": {
        const replyTo = cmd.kind === "chat" && cmd.reply && lastChat ? lastChat : undefined;
        const sent = await sendMessage(cfgOf(cmd.sender), cmd.kind === "chat" ? "all" : cmd.to, cmd.body, replyTo ? { replyTo } : {});
        if (cmd.kind === "chat") lastChat = sent.id;
        if (replyTo) replyOf.set(sent.id, replyTo);
        sentIds.set(sent.id, `${cmd.kind} ${addr(cmd.sender)}->${cmd.to ?? "all"} "${cmd.body}"`);
        for (const r of expectedReaders(cmd, channel)) expected[r].set(sent.id, cmd);
        trace.push(`${sent.id}: ${sentIds.get(sent.id)} expect [${expectedReaders(cmd, channel).map((r) => addr(READERS[r])).join(" ")}]`);
        break;
      }
      case "phone": {
        const ev = fake.inject(broadcastTopic(base.project), cmd.body);
        const id = ev?.id ?? (await ev)?.id;
        sentIds.set(id, `phone "${cmd.body}"`);
        for (const r of expectedReaders(cmd, channel)) expected[r].set(id, cmd);
        trace.push(`${id}: ${sentIds.get(id)} expect [${expectedReaders(cmd, channel).map((r) => addr(READERS[r])).join(" ")}]`);
        break;
      }
      case "thread": {
        const copies = [];
        const onPublished = (ev) => {
          const m = parseEnvelope(ev.message);
          copies.push({ id: ev.id, to: m.toSession ? `${m.to}#${m.toSession}` : m.to });
        };
        const replyTo = cmd.reply && lastChat ? lastChat : undefined;
        const sent = await sendToThread(cfgOf(cmd.sender), `thread:${THREAD}`, cmd.body, { client, sessions: registry, owned: [], onPublished, ...(replyTo ? { replyTo } : {}) });
        const want = expectedReaders(cmd, channel).map((r) => addr(READERS[r]));
        assert.deepEqual([...sent.delivered].sort(), [...want].sort(), `thread recipients for ${addr(cmd.sender)} "${cmd.body}" rows ${JSON.stringify(channel.sessions)}`);
        assert.deepEqual(copies.map((c) => c.to).sort(), [...want].sort());
        for (const c of copies) {
          threadOf.add(c.id);
          if (replyTo) replyOf.set(c.id, replyTo);
          sentIds.set(c.id, `thread copy of ${sent.id} ${addr(cmd.sender)}->${c.to} "${cmd.body}"`);
          expected[READERS.findIndex((x) => addr(x) === c.to)].set(c.id, cmd);
        }
        trace.push(`thread ${sent.id} ${addr(cmd.sender)} "${cmd.body}" copies [${copies.map((c) => `${c.id}:${c.to}`).join(" ")}]`);
        break;
      }
      case "claim": note(cmd.reader, await claimInbox(cfgOf(READERS[cmd.reader]), { limit: cmd.limit, now: clock }), "claim"); break;
      case "claim2": {
        const c = cfgOf(READERS[cmd.reader]);
        const [a, b] = await Promise.all([claimInbox(c, { limit: cmd.limit, now: clock }), claimInbox(c, { limit: cmd.limit, now: clock })]);
        note(cmd.reader, a, "claimA"); note(cmd.reader, b, "claimB");
        break;
      }
      case "peek": {
        const out = await claimInbox(cfgOf(READERS[cmd.reader]), { commit: false, now: clock });
        for (const m of out) assert.ok(!got[cmd.reader].includes(m.id), `peek shows delivered ${m.id}`);
        break;
      }
      case "pump": {
        // runner/runner.ts pumpTick: a peek on the live lane, then one reservation per new direct message.
        const r = cmd.reader;
        const c = cfgOf(READERS[r]);
        const fresh = (m) => !started.has(`${r}:${m.id}`);
        const peeked = await claimInbox(c, { commit: false, limit: 2, now: clock, accept: (m) => direct(m) && fresh(m), peek: lane });
        for (const m of peeked) {
          started.add(`${r}:${m.id}`);
          const own = await reserveDelivery(c, [m.id], { now: clock });
          if (own.length) inflight.push({ r, m });
        }
        break;
      }
      case "settle": {
        const job = inflight.shift();
        if (!job) break;
        const c = cfgOf(READERS[job.r]);
        if (cmd.outcome === "ok") {
          await markDelivered(c, [job.m.id]);
          note(job.r, [job.m], "push");
        } else if (cmd.outcome === "fail") await releaseDelivery(c, [job.m.id]);
        // crash: the reservation stays until it expires.
        break;
      }
      // A live push renews or settles its reservation within 60 s, so time passes only with no push in flight.
      case "tick": if (!inflight.length) clock += RESERVE_MS + 1000; break;
      case "restartRunner": {
        // A runner restart forgets its peek lane and started ids; pushes in flight die with their reservations held.
        lane = { lane: "live", cursors: new Map() };
        started = new Set();
        inflight.length = 0;
        break;
      }
    }
  }
  // Settle pushes still in flight, let crashed reservations expire, then drain every reader.
  for (const job of inflight.splice(0)) {
    await markDelivered(cfgOf(READERS[job.r]), [job.m.id]);
    note(job.r, [job.m], "push");
  }
  clock += RESERVE_MS + 1000;
  for (let r = 0; r < READERS.length; r += 1) {
    for (let i = 0; i < 20; i += 1) {
      const out = await claimInbox(cfgOf(READERS[r]), { limit: 20, now: clock });
      if (!out.length) break;
      note(r, out, "drain");
    }
  }
  return { expected, got, sentIds, trace };
}

test("routing model: every reader takes exactly the messages addressed to it, once (memory bus)", { timeout: 1_800_000 }, async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "ai-collab-routing-model-");
  await fc.assert(fc.asyncProperty(fc.tuple(rowArb, rowArb, rowArb), fc.array(commandArb, { minLength: 1, maxLength: 14 }), async (rows, cmds) => {
    const { expected, got, sentIds, trace } = await runScenario(fake, root, rows, cmds);
    for (let r = 0; r < READERS.length; r += 1) {
      const who = addr(READERS[r]);
      const seen = new Set();
      const want = new Set(expected[r].keys());
      for (const id of got[r]) {
        const key = id;
        assert.ok(!seen.has(key), `${who} got ${key} (${sentIds.get(id) ?? "thread copy"}) twice\n${trace.join("\n")}`);
        seen.add(key);
        assert.ok(want.has(key), `${who} got ${key} (${sentIds.get(id) ?? "thread copy"}) it should not\n${trace.join("\n")}`);
      }
      for (const key of want) assert.ok(seen.has(key), `${who} never got ${key} (${sentIds.get(key) ?? key})\n${trace.join("\n")}`);
    }
  }), { numRuns: NUM_RUNS, ...SEED });
});
