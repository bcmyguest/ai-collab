import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo } from "./helpers/runner-ctx.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { REDACTED } from "../lib/redact.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A value the runner's env holds under a secret-named variable. It must never reach a runner log line.
const SEED = "sk-runner-log-seed-0123456789";

function setup(url) {
  const home = tempDir({ after }, "temmo-redact-log-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000",
    TEMMO_TEST_RUNNER_SECRET: SEED,
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  return { env, cfg, db: path.join(home, "state", "runner.db") };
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

test("a runner log line carrying a seeded env secret is written masked by createRunner", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake.url);
  const lines = [];
  const adapter = createFakeAdapter({ harness: "codex" });
  // The adapter logs a line through the runner's own logger, with the secret in it.
  const leaky = { ...adapter, open: async (options, sessionCtx) => { sessionCtx.log(`opened with ${SEED}`); return adapter.open(options, sessionCtx); } };
  const runner = createRunner({
    projects: [ctx.cfg],
    adapters: new Map([["codex", leaky]]),
    durable: openDurable(ctx.db),
    env: ctx.env, startGapMs: 0, watch: false,
    log: (line) => lines.push(line),
  });
  await runner.boot();
  try {
    await runner.start({ project: "demo", harness: "codex", prompt: "hello", place: "folder" });
    await until(() => lines.some((l) => l.includes("opened with")), "the adapter's log line");
    const logged = lines.filter((l) => l.includes("opened with"));
    assert.deepEqual(logged, [`codex: opened with ${REDACTED}`]);
    assert.ok(lines.every((l) => !l.includes(SEED)), "the raw secret must not reach any runner log line");
  } finally {
    await runner.stop();
  }
});
