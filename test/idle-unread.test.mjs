// A queued operator message to an idle host Claude session that no push reaches is marked unread, session idle.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { sendMessage } from "../lib/messaging.ts";
import { idleUnreachable } from "../lib/deliver-push.ts";
import { markStopRunning } from "../lib/stop.ts";
import { processStart } from "../lib/process.ts";
import { writeState } from "../lib/state.ts";
import { createUi } from "../web/server/ui.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const CLAUDE_ID = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const LABEL = sessionLabel(CLAUDE_ID);
const ADDRESS = `claude#${LABEL}`;
const base = "http://127.0.0.1:8796";

// A registered host Claude session (this test's pid) whose Claude record says idle; the messaging gate is closed.
async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator", TEMMO_PEERS: "claude", stateDir: tempDir(fileEnd, "temmo-state-") });
  const cfg = loadConfig(env);
  const registry = join(cfg.stateDir, cfg.project, "registry");
  mkdirSync(registry, { recursive: true });
  writeState(join(registry, `${ADDRESS}.json`), {
    id: ADDRESS, sessionId: CLAUDE_ID, cwd: "/tmp", harness: "claude", event: "Stop", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid),
  });
  const claudeDir = join(cfg.stateDir, ".claude");
  mkdirSync(join(claudeDir, "sessions"), { recursive: true });
  const record = (status, extra = {}) => writeFileSync(join(claudeDir, "sessions", `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: CLAUDE_ID, status, cwd: "/tmp", ...extra }));
  record("idle");
  const session = { id: ADDRESS, harness: "claude", sessionId: CLAUDE_ID, peer: "claude", session: LABEL, cwd: "/tmp", online: true, pid: process.pid, pidStart: processStart(process.pid) };
  return { cfg, env: { ...env, HOME: cfg.stateDir }, claudeDir, record, session };
}

// A listening socket and peer token, so claudeTarget finds a live push path once the gate is open.
async function openGate(t, claudeDir, record) {
  const socketPath = join(tempDir({ after }, "iu-sock-"), "s.sock");
  const server = createServer(() => {});
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); rmSync(socketPath, { force: true }); }));
  writeFileSync(join(claudeDir, "settings.json"), JSON.stringify({ crossSessionInbound: "accept" }));
  writeFileSync(join(claudeDir, "sessions", `${process.pid}.k1.key`), "peer-token\n");
  record("idle", { messagingSocketPath: socketPath });
}

test("an idle Claude session with a closed gate and no hold is unreachable; busy, held, offline or socket-reachable is not", async (t) => {
  const { cfg, env, claudeDir, record, session } = await setup(t);
  assert.equal(idleUnreachable(session, { env, cfg }), true);
  assert.equal(idleUnreachable({ ...session, online: false }, { env, cfg }), false);
  assert.equal(idleUnreachable({ ...session, harness: "codex" }, { env, cfg }), false);
  assert.equal(idleUnreachable({ ...session, runningJobs: 1 }, { env, cfg }), false, "a background job ends in a turn");
  const release = markStopRunning({ ...cfg, peer: "claude", session: LABEL });
  assert.equal(idleUnreachable(session, { env, cfg }), false, "the Stop hook's hold delivers");
  release();
  record("busy");
  assert.equal(idleUnreachable(session, { env, cfg }), false, "a running turn's hooks deliver");
  await openGate(t, claudeDir, record);
  assert.equal(idleUnreachable(session, { env, cfg }), false, "the socket push delivers");
});

test("the session chat marks a queued message to an idle unreachable Claude session, and Retry delivery says why it waits", async (t) => {
  const { cfg, env, record } = await setup(t);
  const sent = await sendMessage({ ...cfg, peer: "operator" }, ADDRESS, "are you there?", { operatorThread: true });
  const ui = createUi({ cfg, env });
  t.after(() => ui.close());
  async function queued() {
    const ctrl = new AbortController();
    const stream = sse(ui.events(new Request(`${base}/api/events?session=${encodeURIComponent(ADDRESS)}`, { signal: ctrl.signal })));
    try { return (await stream.next()).value.data.messages.find(m => m.id === sent.id); }
    finally { ctrl.abort(); }
  }
  const item = await queued();
  assert.equal(item.queued, true);
  assert.equal(item.idleUnread, true);
  const retry = await ui.handle(new Request(`${base}/api/queue`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ target: ADDRESS, id: sent.id, queueAction: "steer" }),
  }), "queue");
  assert.equal(retry.status, 200);
  assert.match((await retry.json()).status, /idle.*next terminal turn/);
  record("busy");
  const busy = await queued();
  assert.equal(busy.queued, true);
  assert.equal(busy.idleUnread, undefined);
});
