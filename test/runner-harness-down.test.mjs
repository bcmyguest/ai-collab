// A runner-owned harness that exits or goes silent shows offline with the reason; a send queues behind a restart it offers.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { listSessions } from "../lib/sessions/registry.ts";
import { createRunner } from "../runner/runner.ts";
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

// One owned codex session on the fake adapter; the clock is a variable the test moves and handles are the fake processes.
async function withSession(t, prompt, run) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "temmo-harness-down-");
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL, TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  let clock = 1_000_000;
  const handles = [];
  const adapter = createFakeAdapter({ harness: "codex" });
  for (const op of ["open", "resume"]) {
    const original = adapter[op].bind(adapter);
    adapter[op] = async (...args) => { const handle = await original(...args); handles.push(handle); return handle; };
  }
  const runner = createRunner({
    projects: [cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(path.join(home, "state", "runner.db")),
    env, startGapMs: 0, watch: false, now: () => clock,
  });
  await runner.boot();
  try {
    const address = (await runner.start({ project: "demo", harness: "codex", prompt, place: "folder" })).session;
    const listed = () => listSessions(cfg).find((s) => s.id === address);
    const sent = (text) => adapter.calls.filter((c) => c.op === "send" && c.text.includes(text));
    await run({ runner, adapter, address, handles, listed, sent, advance: (ms) => { clock += ms; } });
  } finally {
    await runner.stop();
  }
}

test("an exited harness is offline with its reason; the next send offers a restart, which delivers the queued message", (t) => withSession(t, "hello", async ({ runner, adapter, address, handles, listed, sent }) => {
  await until(() => runner.get(address).status === "idle" && listed()?.online, "first turn to finish");
  handles[0].crash("the fake harness process exited");
  assert.equal(listed().online, false);
  assert.equal(listed().offlineReason, "the fake harness process exited");

  const answer = await runner.send(address, { text: "are you there?" });
  assert.deepEqual(answer, { status: "offline", detail: "the fake harness process exited", restart: true });
  await runner.pump();
  assert.equal(sent("are you there?").length, 0, "nothing reaches a dead harness");
  assert.equal(adapter.calls.filter((c) => c.op === "resume").length, 0, "no silent restart");

  assert.deepEqual(await runner.restart(address), { status: "restarted" });
  await until(() => sent("are you there?").length === 1, "queued message delivered after the restart");
  assert.equal(adapter.calls.filter((c) => c.op === "resume").length, 1);
  await until(() => runner.get(address).status === "idle", "restarted turn to finish");
  assert.equal(listed().online, true);
  assert.equal(listed().offlineReason, undefined);
}));

test("a harness silent past the stall limit is offline with the reason; restart cuts the hung run and delivers the queued message", (t) => withSession(t, "hang please", async ({ runner, adapter, address, listed, sent, advance }) => {
  await until(() => runner.get(address).status === "running", "turn to start");
  advance(30 * 60_000 + 1);
  await runner.pump();
  assert.equal(listed().online, false);
  assert.equal(listed().offlineReason, "no harness activity for 30 minutes");

  const answer = await runner.send(address, { text: "status?", steer: true });
  assert.equal(answer.status, "offline");
  assert.equal(answer.restart, true);
  assert.equal(adapter.calls.filter((c) => c.op === "steer").length, 0, "no steer into a silent harness");

  assert.deepEqual(await runner.restart(address), { status: "restarted" });
  assert.equal(adapter.calls.filter((c) => c.op === "close").length, 1, "the silent handle is closed");
  await until(() => sent("status?").length === 1, "queued message delivered after the restart");
  assert.equal(listed().online, true);
  assert.equal(listed().offlineReason, undefined);
}));

test("restart of a live harness changes nothing", (t) => withSession(t, "hello", async ({ runner, adapter, address, listed }) => {
  await until(() => runner.get(address).status === "idle", "first turn to finish");
  assert.deepEqual(await runner.restart(address), { status: "online" });
  assert.equal(adapter.calls.filter((c) => c.op === "close").length, 0);
  assert.equal(listed().online, true);
}));
