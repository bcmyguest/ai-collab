// Model-based test of operator push notifications: questions, choices, approvals and direct messages through the UI
// server's hub into the real web-push sender, against a reference model of which item pushes once per device.
import assert from "node:assert/strict";
import { createECDH, createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import fc from "fast-check";
import { broadcastTopic, inboxTopic, loadConfig } from "../lib/config.ts";
import { approvalMessage, approvalRequest } from "../lib/approvals.ts";
import { askQuestion } from "../lib/questions.ts";
import { writeAlertLevel } from "../lib/alerts.ts";
import { setProjectClosed } from "../lib/catalog/projects.ts";
import { createPush } from "../web/server/push.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const NUM_RUNS = Number(process.env.FC_RUNS ?? 40);
const SEED = process.env.FC_SEED ? { seed: Number(process.env.FC_SEED) } : {};
const SUBJECT = "mailto:test@example.invalid";
const DEVICES = ["http://127.0.0.1:9/send/phone", "http://127.0.0.1:9/send/laptop"];
const LEVELS = ["all", "questions-and-direct", "questions", "none"];
const KINDS = ["question", "important", "choice", "approval", "dm"];
const FENCE_MS = 15000;
// A restart replays history asynchronously, so sends can trail the fence under load: poll the invariant.
const SETTLE_MS = 15000;

// docs/phone-ui.md "Phone alerts": questions cover ask_question and approvals; direct replies are agent replies.
const buzzes = (level, kind) => level === "all" || (level !== "none" && (kind !== "dm" ? true : level === "questions-and-direct"));

function browserKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

/** Abstract state: items in arrival order, which keys went out, alert level, closed flag, server up. */
const initialModel = () => ({ items: [], sent: new Set(), expected: new Map(), level: "all", hidden: false, up: true, pending: [] });

// The documented rule: an item pushes once, while still pending, when the level buzzes and the project is open.
function consider(m, item) {
  const closed = item.closed;
  if (m.hidden || closed || m.sent.has(item.key) || !buzzes(m.level, item.kind)) return;
  m.sent.add(item.key);
  for (const d of DEVICES) m.expected.set(item.key + " " + d, 1);
}

async function openReal() {
  const ntfy = await startFakeNtfy();
  const root = tempDir(fileEnd, "ai-collab-nm-root-");
  const xdg = tempDir(fileEnd, "ai-collab-nm-xdg-");
  mkdirSync(path.join(xdg, "ai-collab"), { recursive: true });
  writeFileSync(path.join(xdg, "ai-collab", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const env = { ...peerEnv(ntfy, { peer: "alice" }), XDG_CONFIG_HOME: xdg };
  const cfg = loadConfig(env);
  const bob = { ...loadConfig({ ...peerEnv(ntfy, { peer: "bob" }), XDG_CONFIG_HOME: xdg }), session: "0000000000000001" };
  const pushDir = tempDir(fileEnd, "ai-collab-nm-push-");
  const sends = new Map();
  let current = "";
  const fetch = async (endpoint) => {
    const k = current + " " + endpoint;
    sends.set(k, (sends.get(k) ?? 0) + 1);
    return new Response(null, { status: 201 });
  };
  const real = { ntfy, env, cfg, bob, pushDir, sends, ui: null, db: null, fences: 0 };
  real.start = () => {
    const push = createPush({ dir: pushDir, subject: SUBJECT, allowHttp: true, fetch });
    for (const endpoint of DEVICES) push.subscribe({ endpoint, keys: real.keys?.[endpoint] ?? (real.keys = { ...real.keys, [endpoint]: browserKeys() })[endpoint] });
    // fetch runs synchronously inside notify, so the key set here labels its sends.
    const notifier = { ...push, notify: (key, message) => { current = key; try { return push.notify(key, message); } finally { current = ""; } } };
    real.ui = createUi({ cfg, env, push: notifier });
  };
  real.stop = () => { real.ui.close(); real.ui = null; };
  real.close = async () => { if (real.ui) real.stop(); real.db?.close(); await ntfy.close(); };
  const file = path.join(cfg.stateDir, "ui-history", createHash("sha256").update(JSON.stringify([cfg.url, cfg.token])).digest("hex") + ".sqlite");
  // The hub writes an event to its history and calls the listener in one synchronous step: a stored fence means every
  // earlier event on that topic has been notified.
  real.fence = async () => {
    const tag = `fence-${++real.fences}-${randomBytes(4).toString("hex")}`;
    ntfy.inject(broadcastTopic("demo"), tag);
    ntfy.inject(inboxTopic("demo", "bob"), tag);
    const deadline = Date.now() + FENCE_MS;
    for (;;) {
      try {
        real.db ??= new DatabaseSync(file, { readOnly: true });
        const row = real.db.prepare("SELECT COUNT(*) AS n FROM events WHERE payload LIKE ?").get(`%${tag}%`);
        if (row.n >= 2) return;
      } catch { /* history file not created yet */ }
      if (Date.now() > deadline) throw new Error("fence timed out");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  real.start();
  return real;
}

async function settle(m, r) {
  if (!m.up) return;
  await r.fence();
  const expected = Object.fromEntries([...m.expected].sort());
  const end = Date.now() + SETTLE_MS;
  for (;;) {
    try {
      assert.deepEqual(Object.fromEntries([...r.sends].sort()), expected);
      return;
    } catch (e) {
      if (Date.now() > end) throw e;
      await new Promise((res) => setTimeout(res, 25));
    }
  }
}

class Ask {
  constructor(kind) { this.kind = kind; }
  check = () => true;
  async run(m, r) {
    let key;
    if (this.kind === "dm") {
      const ev = r.ntfy.inject(inboxTopic("demo", "bob"), JSON.stringify({ v: 1, kind: "msg", from: "bob", session: r.bob.session, to: "operator", operatorThread: true, body: "Done " + randomBytes(3).toString("hex") }));
      key = ev.id;
    } else if (this.kind === "approval") {
      key = randomBytes(6).toString("hex");
      r.ntfy.inject(broadcastTopic("demo"), approvalMessage(r.bob, "claude", approvalRequest("claude", "permissionrequest", { tool_name: "Bash", tool_input: { command: "ls" } }), { id: key, expiresAt: Date.now() + 600_000 }));
    } else {
      const opts = { seconds: 0, important: this.kind === "important", ...(this.kind === "choice" ? { choices: [{ label: "Yes" }, { label: "No" }] } : {}) };
      key = (await askQuestion(r.bob, "Proceed?", opts)).id;
    }
    const item = { key: "demo:" + key, id: key, kind: this.kind, closed: false };
    m.items.push(item);
    if (m.up) consider(m, item);
    await settle(m, r);
  }
  toString() { return `Ask(${this.kind})`; }
}

class Close {
  constructor(index, how) { this.index = index; this.how = how; }
  check = (m) => m.items.some((i) => i.kind !== "dm");
  async run(m, r) {
    const open = m.items.filter((i) => i.kind !== "dm");
    const item = open[this.index % open.length];
    const topic = broadcastTopic("demo");
    if (this.how === "reply") r.ntfy.inject(topic, `reply ${item.id} ${item.kind === "approval" ? "allow" : item.kind === "choice" ? "Yes" : "ok"}`);
    else r.ntfy.inject(topic, JSON.stringify({ v: 1, kind: "approval-end", from: this.how === "skip" ? "operator" : "bob", id: item.id, reason: this.how === "skip" ? "skipped" : "timeout" }));
    // A timeout end closes approval cards; ask_question has no timeout end, so only reply and skip close it.
    if (this.how !== "timeout" || item.kind === "approval" || item.kind === "choice") {
      item.closed = true;
    }
    await settle(m, r);
  }
  toString() { return `Close(${this.index},${this.how})`; }
}

class Level {
  constructor(level) { this.level = level; }
  check = () => true;
  async run(m, r) { writeAlertLevel(r.env, this.level); m.level = this.level; await settle(m, r); }
  toString() { return `Level(${this.level})`; }
}

class Hide {
  constructor(hidden) { this.hidden = hidden; }
  check = () => true;
  async run(m, r) { setProjectClosed(r.env, "demo", this.hidden); m.hidden = this.hidden; await settle(m, r); }
  toString() { return `Hide(${this.hidden})`; }
}

class Down {
  check = (m) => m.up;
  async run(m, r) { r.stop(); m.up = false; }
  toString() { return "Down"; }
}

class Up {
  check = (m) => !m.up;
  async run(m, r) {
    r.start();
    m.up = true;
    // A restart replays the stored history: every item is considered again, as of now.
    for (const item of m.items) consider(m, item);
    await settle(m, r);
  }
  toString() { return "Up"; }
}

const commands = [
  fc.constantFrom(...KINDS).map((k) => new Ask(k)),
  fc.tuple(fc.nat(9), fc.constantFrom("reply", "skip", "timeout")).map(([i, how]) => new Close(i, how)),
  fc.constantFrom(...LEVELS).map((l) => new Level(l)),
  fc.boolean().map((h) => new Hide(h)),
  fc.constant(new Down()),
  fc.constant(new Up()),
];

test("each pending operator item pushes once per device, never after it closes, across levels, closes and restarts", { timeout: 3_600_000 }, async () => {
  await fc.assert(fc.asyncProperty(fc.commands(commands, { maxCommands: 12 }), async (cmds) => {
    const real = await openReal();
    try {
      await fc.asyncModelRun(() => ({ model: initialModel(), real }), cmds);
    } finally {
      await real.close();
    }
  }), { numRuns: NUM_RUNS, ...SEED });
});
