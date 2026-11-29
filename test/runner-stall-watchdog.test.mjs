// The runner's pump warns a parent once when its running child has had no adapter activity past AI_COLLAB_STALL_MS.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EventType } from "@ag-ui/core";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const TO_CODEX = "ai-collab-demo--to--codex";
const stalls = (fake) => fake.state.publishes.filter((p) => p.topic === TO_CODEX)
  .map((p) => parseWireEnvelope(p.message))
  .filter((e) => e?.body?.includes("has had no activity for"));

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// A parent and a spawned child whose turn hangs; the clock is a variable the test moves, no real waiting.
async function withStalledChild(t, envExtra, run) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "ai-collab-stall-watchdog-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_URL: fake.url,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "codex,claude,operator,runner",
    AI_COLLAB_STATE_DIR: path.join(home, "state"), AI_COLLAB_OPENSHELL_BIN: FAKE_OPENSHELL, AI_COLLAB_TIMEOUT_MS: "2000",
    ...envExtra,
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  let clock = 1_000_000;
  const contexts = [];
  const adapter = createFakeAdapter({ harness: "codex", capabilities: { places: ["folder", "worktree", "openshell"], openshellStarts: true } });
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => { contexts.push(ctx); return open(options, ctx); };
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(path.join(home, "state", "runner.db")),
    env, startGapMs: 0, watch: false, now: () => clock,
  });
  await runner.boot();
  try {
    const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
    const child = (await runner.start({ project: "demo", harness: "codex", prompt: "hang please", place: "folder", managed: true, parent, spawn: true, system: false })).session;
    await until(() => runner.get(child).status === "running", "child turn to start");
    await run({ fake, runner, parent, child, advance: (ms) => { clock += ms; }, emitChild: (e) => contexts[1].emit(e) });
  } finally {
    await runner.stop();
  }
}

test("a silent child gets its parent one stall notice per stall, and a new stall warns again", (t) => withStalledChild(t, {}, async ({ fake, runner, parent, child, advance, emitChild }) => {
  advance(30 * 60_000 + 1);
  await runner.pump();
  const first = await until(() => stalls(fake)[0], "stall notice");
  assert.equal(first.from, "codex");
  assert.equal(first.session, child.split("#")[1]);
  assert.equal(first.toSession, parent.split("#")[1]);
  assert.match(first.body, new RegExp(`^\\[spawn_agent\\] ${child} has had no activity for 30 minutes`));
  await runner.pump();
  await runner.pump();
  assert.equal(stalls(fake).length, 1, "one notice per stall");
  assert.equal(runner.get(child).status, "running", "the watchdog only reports, it never cuts the run");

  emitChild({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m-alive", role: "assistant", delta: "still working" });
  advance(30 * 60_000 + 1);
  await runner.pump();
  await until(() => stalls(fake).length === 2, "second stall notice");
}));

test("AI_COLLAB_STALL_MS sets the limit", (t) => withStalledChild(t, { AI_COLLAB_STALL_MS: "60000" }, async ({ fake, runner, advance }) => {
  advance(60_001);
  await runner.pump();
  const first = await until(() => stalls(fake)[0], "stall notice");
  assert.match(first.body, /has had no activity for 1 minute\b/);
  advance(60_001);
  await runner.pump();
  assert.equal(stalls(fake).length, 1, "still one notice while the silence continues");
}));
