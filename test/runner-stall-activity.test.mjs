// The runner stamps each owned session's last adapter activity and shows it as lastActivityAt in the session view.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EventType } from "@ag-ui/core";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { route } from "../runner/control.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("the session view carries lastActivityAt, set at turn start and on every adapter event", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "ai-collab-stall-activity-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_URL: fake.url,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "codex,claude,operator,runner",
    AI_COLLAB_STATE_DIR: path.join(home, "state"), AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  // The runner's clock is a variable the test moves; no real waiting.
  let clock = 1_000_000;
  const contexts = [];
  const adapter = createFakeAdapter({ harness: "codex" });
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => { contexts.push(ctx); return open(options, ctx); };
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(path.join(home, "state", "runner.db")),
    env, startGapMs: 0, watch: false, now: () => clock,
  });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "first", place: "folder" });
    await until(() => runner.get(session).status === "idle", "first turn to end");
    assert.equal(runner.get(session).lastActivityAt, clock, "the turn's events stamp the clock");

    clock += 60_000;
    await runner.send(session, { text: "second" });
    await until(() => runner.get(session).status === "idle", "second turn to end");
    assert.equal(runner.get(session).lastActivityAt, clock, "a new turn stamps the clock at its start");

    clock += 60_000;
    contexts[0].emit({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: "m-idle", role: "assistant", delta: "tick" });
    assert.equal(runner.get(session).lastActivityAt, clock, "any adapter event stamps the clock");

    const [status, body] = await route(runner, "GET", new URL("http://runner/v1/sessions"), undefined);
    assert.equal(status, 200);
    assert.equal(body.sessions.find((s) => s.session === session).lastActivityAt, clock, "GET /v1/sessions carries lastActivityAt");
  } finally {
    await runner.stop();
  }
});
