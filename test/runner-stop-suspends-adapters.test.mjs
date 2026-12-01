// A runner stop tells each adapter to suspend before it closes the session handles, so an adapter can keep what a restart resumes into.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

test("stop() calls suspend() on every adapter before closing a live handle", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "ai-collab-runner-suspend-");
  const root = path.join(home, "demo");
  mkdirSync(root, { recursive: true });
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_URL: fake.url, AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "opencode,operator,runner", AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const order = [];
  const adapter = createFakeAdapter({ harness: "opencode" });
  adapter.suspend = () => order.push("suspend");
  const shutdown = adapter.shutdown;
  adapter.shutdown = async () => { order.push("shutdown"); await shutdown(); };
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([["opencode", adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 2000, now: () => 1_800_000_000_000 });
  await runner.boot();
  const made = await runner.start({ project: "demo", harness: "opencode", prompt: "go", system: false });
  assert.equal(made.status, "started", JSON.stringify(made));
  await runner.stop();
  assert.deepEqual(order, ["suspend", "shutdown"]);
});
