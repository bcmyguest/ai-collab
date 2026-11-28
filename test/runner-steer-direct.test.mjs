// A direct bus message to a running owned session folds into the running turn; an fyi one waits for the next run.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";

function setup(fake) {
  const home = tempDir({ after }, "ai-collab-steer-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_URL: fake.url,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "codex,claude,operator,runner",
    AI_COLLAB_STATE_DIR: path.join(home, "state"), AI_COLLAB_TIMEOUT_MS: "2000",
  };
  return { env, cfg: loadConfig(env, { cwd: root }), db: path.join(home, "state", "runner.db") };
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

const direct = (label, body, extra = {}) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true, ts: new Date().toISOString(), body, ...extra });

test("a plain direct message steers a running session; an fyi one queues for the next run", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "codex" });
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0 });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "hang please" });
    await until(() => runner.get(session).status === "running", "running");
    const label = session.split("#")[1];
    fake.inject("ai-collab-demo--to--codex", direct(label, "stuck?"));
    await until(() => adapter.calls.some((c) => c.op === "steer" && c.text.includes("stuck?")), "the plain message steered");
    fake.inject("ai-collab-demo--to--codex", direct(label, "for later", { priority: "fyi" }));
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!adapter.calls.some((c) => c.op === "steer" && c.text.includes("for later")), "fyi never steers");
    assert.equal(runner.get(session).status, "running");
  } finally {
    await runner.stop();
    await fake.close();
  }
});
