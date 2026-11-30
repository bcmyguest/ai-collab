// runner setModel switches any owned session whose handle has setModel (Claude, Cursor, pi) and refuses one without it.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { wrapOpen } from "./helpers/fake-adapter-hooks.mjs";
import { tempDir } from "./helpers/tmp.mjs";

function setup(fake) {
  const home = tempDir({ after }, "ai-collab-set-model-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_URL: fake.url,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "codex,claude,cursor,pi,operator,runner",
    AI_COLLAB_STATE_DIR: path.join(home, "state"), AI_COLLAB_TIMEOUT_MS: "2000",
  };
  return { env, cfg: loadConfig(env, { cwd: root }), db: path.join(home, "state", "runner.db") };
}

async function idleSession(harness, { switches = true } = {}) {
  const fake = await startFakeNtfy();
  after(() => fake.close());
  const ctx = setup(fake);
  const seen = [];
  const base = createFakeAdapter({ harness });
  const adapter = switches ? wrapOpen(base, async (options, context, open) => ({ ...(await open(options, context)), async setModel(model) { seen.push(model); } })) : base;
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([[harness, adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: false });
  after(() => runner.stop());
  await runner.boot();
  const started = await runner.start({ project: "demo", harness, prompt: "hi", model: harness === "pi" ? "lemonade/qwen" : "auto" });
  for (let end = Date.now() + 4000; runner.get(started.session).status !== "idle";) {
    if (Date.now() > end) throw new Error("timed out waiting for idle");
    await new Promise((r) => setTimeout(r, 10));
  }
  return { runner, ctx, seen, ...started };
}

for (const [harness, model] of [["pi", "lemonade/qwen-coder"], ["cursor", "gpt-5"]]) {
  test(`a runner-owned ${harness} session switches models through its handle and records the new one`, async () => {
    const { runner, ctx, seen, session, nativeId } = await idleSession(harness);
    assert.deepEqual(await runner.setModel(session, model), { status: "Model switched", model, detail: model });
    assert.deepEqual(seen, [model]);
    assert.equal(readOwned(ctx.cfg, sessionLabel(nativeId)).model, model);
  });
}

test("a runner-owned session whose handle has no setModel is refused with its harness named", async () => {
  const { runner, session } = await idleSession("codex", { switches: false });
  await assert.rejects(runner.setModel(session, "gpt-6"), (error) => error.status === 409 && /A runner-owned codex session cannot switch models/.test(error.message));
});
