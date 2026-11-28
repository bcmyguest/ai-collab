// A parent that closes its spawned child ends it for good: input queued on the child is reported undelivered, not run in a wake.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner, WAKE } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";

function setup(fake) {
  const home = tempDir({ after }, "ai-collab-close-child-");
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

test("closing a spawned child with queued input starts no wake run", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "codex", capabilities: { places: ["folder", "worktree", "openshell"], openshellStarts: true } });
  const durable = openDurable(ctx.db);
  const runner = createRunner({ projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable, env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0 });
  await runner.boot();
  try {
    const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
    const child = (await runner.start({ project: "demo", harness: "codex", prompt: "hang please", place: "folder", managed: true, parent, spawn: true, system: false })).session;
    await until(() => runner.get(child).status === "running", "the child running");
    const ev = fake.inject("ai-collab-demo--to--codex", direct(child.split("#")[1], "for later", { priority: "fyi" }));
    await new Promise((r) => setTimeout(r, 300));
    await runner.closeChild(child, parent);
    await until(() => runner.get(child).status === "ended", "the child ended");
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(durable.status(`${WAKE}:${child}:${ev.id}`), null, "a wake started on the closed child");
    assert.equal(runner.get(child).status, "ended");
    assert.ok(!adapter.calls.some((c) => c.op === "send" && c.text.includes("for later")), "the queued input ran");
  } finally {
    await runner.stop();
    await fake.close();
  }
});
