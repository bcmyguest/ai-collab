// Closed spawned children are offline in the registry and free their cap slots, across a runner restart too.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { listSessions } from "../lib/sessions/registry.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

// The parent is a live owned session the runner started, so its address is known only at run time.
const TO_CODEX = "temmo-demo--to--codex";

// A throwaway HOME with projects.json, a state dir and a durable log, as test/runner.test.mjs sets up.
function setup(t, fake) {
  const home = tempDir(fileEnd, "temmo-runner-spawn-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL, TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  return { home, root, env, cfg, db: path.join(home, "state", "runner.db") };
}

function makeRunner(ctx, adapter, { startGapMs = 0, startTimeoutMs } = {}) {
  return createRunner({ projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs, watch: false, ...(startTimeoutMs ? { startTimeoutMs } : {}) });
}

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const reports = (fake) => fake.state.publishes.filter((p) => p.topic === TO_CODEX).map((p) => parseWireEnvelope(p.message)).filter((e) => e?.body?.startsWith("[spawn_agent]"));
let PARENT = "";
const spawnInput = (prompt, parent = PARENT) => ({ project: "demo", harness: "codex", prompt, place: "folder", managed: true, parent, spawn: true, system: false });

async function withRunner(t, run, options = {}) {
  const fake = await startFakeNtfy();
  const ctx = setup(t, fake);
  const adapter = createFakeAdapter({ harness: "codex", capabilities: { places: ["folder", "worktree", "openshell"], openshellStarts: true } });
  const runner = makeRunner(ctx, adapter, options);
  await runner.boot();
  try {
    PARENT = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
    await run({ fake, ctx, adapter, runner });
  } finally {
    await runner.stop();
    await fake.close();
  }
}

const listed = (ctx, ids) => listSessions(ctx.cfg).filter((s) => ids.includes(s.id));

test("closed spawned children are offline in the registry and free the cap, after a runner restart too", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(t, fake);
  const adapter = () => createFakeAdapter({ harness: "codex", capabilities: { places: ["folder", "worktree", "openshell"], openshellStarts: true } });
  const first = makeRunner(ctx, adapter());
  await first.boot();
  const closed = [];
  try {
    PARENT = (await first.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
    for (let i = 0; i < 4; i++) closed.push((await first.start(spawnInput(`child ${i}`))).session);
    await until(() => reports(fake).length === 4, "first reports");
    for (const child of closed) assert.equal((await first.closeChild(child, PARENT)).status, "ended");
    assert.deepEqual(listed(ctx, closed).map((s) => s.online), [false, false, false, false]);
    // A second close of an ended child changes nothing.
    assert.equal((await first.closeChild(closed[0], PARENT)).status, "ended");
  } finally {
    await first.stop();
  }
  const second = makeRunner(ctx, adapter());
  await second.boot();
  try {
    assert.deepEqual(listed(ctx, closed).map((s) => s.online), [false, false, false, false]);
    const fresh = [];
    for (let i = 0; i < 4; i++) fresh.push((await second.start(spawnInput(`new child ${i}`))).session);
    await assert.rejects(second.start(spawnInput("fifth")), { status: 429 });
    assert.deepEqual(listed(ctx, fresh).map((s) => s.online), [true, true, true, true]);
    assert.deepEqual(listed(ctx, closed).map((s) => s.online), [false, false, false, false]);
  } finally {
    await second.stop();
  }
});
