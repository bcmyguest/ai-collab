// A deploy drain's hold reaches the runner: input sent while it holds starts no turn until the hold is released.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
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

test("input sent while the runner holds turns waits, then runs once the hold is released", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-turn-hold-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  const adapter = createFakeAdapter({ harness: "codex" });
  const sent = [];
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => {
    const handle = await open(options, ctx);
    const send = handle.send.bind(handle);
    handle.send = (message) => { sent.push(message.text); return send(message); };
    return handle;
  };
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(path.join(home, "state", "runner.db")),
    env, startGapMs: 0, watch: false,
  });
  await runner.boot();
  try {
    const { session } = await runner.start({ project: "demo", harness: "codex", prompt: "first", place: "folder" });
    await until(() => sent.length === 1 && runner.get(session).status === "idle", "first turn to end");

    const url = new URL("http://runner/v1/turn-hold");
    const [, held] = await route(runner, "POST", url, { ttlMs: 60_000 });
    assert.equal(held.holding, true);
    await runner.send(session, { text: "second" });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(sent.length, 1, "no turn starts while the hold is on");
    assert.equal(runner.get(session).status, "idle", "the held session is not in flight, so a drain can finish");

    await route(runner, "DELETE", url, {});
    await until(() => sent.length === 2, "the held input to run after the release");
    assert.match(sent[1], /second/);
  } finally {
    await runner.stop();
  }
});
