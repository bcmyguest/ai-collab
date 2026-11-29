// Bus stream outage logging (runner.ts watchProject): the first failure of each outage is logged once through the
// runner's logger, a quiet stream's idle reconnect stays quiet, and a persistent rejection leaves a trace.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { loadConfig } from "../lib/config.ts";
import { streamEvents } from "../lib/messaging.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A throwaway HOME with a project config on the given bus URL and a durable log path.
function setup(url) {
  const home = tempDir({ after }, "ai-collab-outage-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_URL: url,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "codex,claude,operator,runner",
    AI_COLLAB_STATE_DIR: path.join(home, "state"), AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  return { home, root, env, cfg, db: path.join(home, "state", "runner.db") };
}

async function until(check, what, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("a persistent bus rejection logs the first failure of each outage once, not every retry", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake.url);
  const lines = [];
  const runner = createRunner({
    projects: [ctx.cfg],
    adapters: new Map([["codex", createFakeAdapter({ harness: "codex" })]]),
    durable: openDurable(ctx.db),
    env: ctx.env, startGapMs: 0, watch: true, pumpMs: 0,
    log: (message) => lines.push(message),
  });
  fake.state.failNext = 100;
  await runner.boot();
  try {
    const outage = () => lines.filter((l) => l.startsWith("bus stream for demo failed:"));
    await until(() => outage().length === 1, "the first outage log");
    assert.match(outage()[0], /subscribe failed: HTTP 500/);
    // The retry after the 1 s backoff fails again: the outage is already logged, so it stays quiet.
    await new Promise((r) => setTimeout(r, 1400));
    assert.equal(outage().length, 1, "only the first failure of an outage is logged");
    // The bus recovers and the stream opens again, which ends the outage.
    fake.state.failNext = 0;
    await until(() => fake.state.subscribes.length > 0, "the stream to reopen");
    // A second outage after the open is logged once too.
    await fake.close();
    await until(() => outage().length === 2, "the second outage log", 8000);
    assert.equal(outage().length, 2, "each outage gets exactly one line");
    assert.match(outage()[1], /ECONNREFUSED|fetch failed|terminated|UND_ERR_SOCKET/);
  } finally {
    await runner.stop();
    await fake.close().catch(() => {});
  }
});

test("an idle timeout is a normal reconnect; an open timeout and an HTTP rejection are outages", async () => {
  const { isStreamIdleTimeout } = await import("../runner/runner.ts");
  // streamEvents aborts a healthy stream that goes quiet with exactly this error (lib/messaging.ts arm()).
  assert.equal(isStreamIdleTimeout(new Error("subscription idle")), true);
  assert.equal(isStreamIdleTimeout(new Error("subscribe failed: HTTP 401")), false);
  assert.equal(isStreamIdleTimeout(undefined), false);
  // The real streamEvents open timeout is an outage, not a quiet stream.
  const never = createServer(() => { /* never responds */ });
  await new Promise((r) => never.listen(0, "127.0.0.1", r));
  const ctx = setup(`http://127.0.0.1:${never.address().port}`);
  try {
    const cfg = { ...ctx.cfg, timeoutMs: 250 };
    await assert.rejects(
      (async () => { for await (const ev of streamEvents(cfg, ["ai-collab-demo--to--all"], {})) void ev; })(),
      (error) => /subscribe timed out/.test(error.message) && isStreamIdleTimeout(error) === false,
    );
  } finally {
    never.close();
  }
});
