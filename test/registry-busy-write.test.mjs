// A busy session registry must not swallow a recordSession write (a lost "ended" write leaves a ghost live
// session): recordSession reports it, and the runner logs a warning naming the session instead of a silent catch.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { listSessions, recordSession } from "../lib/sessions/registry.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A throwaway HOME with projects.json, a state dir, a durable log file and a project config on the fake ntfy.
function setup(fake) {
  const home = tempDir({ after }, "ai-collab-regbusy-");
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
  return { home, root, env, cfg, db: path.join(home, "state", "runner.db") };
}

test("recordSession reports a busy registry instead of dropping the write", async () => {
  const stateDir = tempDir({ after }, "aic-regbusy-");
  const nativeId = "native-ghost-check";
  const cfg = { stateDir, project: "demo", peer: "claude", session: sessionLabel(nativeId), peers: [] };
  const file = path.join(stateDir, "demo", "registry", `claude#${cfg.session}.json`);
  mkdirSync(`${file}.lock`, { recursive: true }); // a held lock: withLock waits its full waitMs, then reports busy
  await assert.rejects(
    recordSession(cfg, { id: nativeId, cwd: stateDir, harness: "claude", event: "ended" }),
    /busy/,
    "a busy registry must reject, not resolve with the write silently skipped",
  );
  rmSync(`${file}.lock`, { recursive: true });
  await recordSession(cfg, { id: nativeId, cwd: stateDir, harness: "claude", event: "ended" });
  const entry = listSessions({ stateDir, project: "demo", peers: [] }).find((s) => s.id === `claude#${cfg.session}`);
  assert.equal(entry?.event, "ended", "the write lands once the lock is free");
});

test("a failed ended write is logged naming the session, and the session still ends", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const adapter = createFakeAdapter({ harness: "codex" });
  const lines = [];
  const runner = createRunner({
    projects: [ctx.cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(ctx.db),
    env: ctx.env, startGapMs: 0, watch: false, log: (message) => lines.push(message),
  });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "hello" });
    const file = path.join(ctx.cfg.stateDir, "demo", "registry", `${session}.json`);
    mkdirSync(`${file}.lock`); // the ended write cannot take the lock
    assert.deepEqual(await runner.close(session), { status: "ended" });
    assert.ok(
      lines.some((l) => l.includes(`could not record ${session} ended`)),
      `expected a logged warning naming ${session}, got: ${JSON.stringify(lines)}`,
    );
    assert.equal(runner.get(session).status, "ended", "the failed registry write does not stop the end");
  } finally {
    await runner.stop();
    await fake.close();
  }
});
