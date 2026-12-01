// A stalled turn with no parent to tell goes to the operator's project channel instead, once per stall.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EventType } from "@ag-ui/core";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const TO_ALL = "ai-collab-demo--to--all";

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("a parentless session's stalled turn tells the operator channel once per stall", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "ai-collab-stall-operator-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_URL: fake.url,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "codex,claude,operator,runner",
    AI_COLLAB_STATE_DIR: path.join(home, "state"), AI_COLLAB_OPENSHELL_BIN: FAKE_OPENSHELL, AI_COLLAB_TIMEOUT_MS: "2000",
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
  t.after(() => runner.stop());
  const session = (await runner.start({ project: "demo", harness: "codex", prompt: "hang please", place: "folder" })).session;
  await until(() => runner.get(session).status === "running", "turn to start");
  const notices = () => fake.state.publishes.filter((p) => p.topic === TO_ALL && p.message.includes("has had no activity for"));

  clock += 30 * 60_000 + 1;
  await runner.pump();
  const [first] = await until(() => notices().length && notices(), "operator stall notice");
  assert.equal(first.message, `${session} has had no activity for 30 minutes; its turn may be stalled. Stop it with: ai-collab interrupt ${session}`);
  assert.equal(first.title, "ai-collab: stalled turn");
  await runner.pump();
  assert.equal(notices().length, 1, "one notice per stall");
  assert.equal(runner.get(session).status, "running", "the watchdog only reports");

  contexts[0].emit({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m-alive", role: "assistant", delta: "still here" });
  clock += 30 * 60_000 + 1;
  await runner.pump();
  await until(() => notices().length === 2, "second stall notice");
});
