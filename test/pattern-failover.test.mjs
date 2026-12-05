// A pattern role whose session cannot start, fails, or is gone continues on its fallback chain; a stuck run is named and settled.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { failoverRole, roleChain, runStatus, startRun } from "../lib/pattern-runs.ts";
import { staleRoles, unsettledLine } from "../lib/pattern-stall.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const MODELS = { claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-6.2-sol"], cursor: ["auto", "deepseek-v41-flash-1017-high"] };
const TEAM = `digraph "duo" {
  pm [agent="cursor:auto", prompt="Plan.", fallback="claude:claude-opus-5-5"];
  engineer [agent="claude:claude-haiku-5-5", prompt="Build."];
  pm -> engineer [on="go", required=true];
  engineer -> done [on="built", required=true];
}`;

async function fixture(t, fallbacks = ["codex:gpt-6.2-sol", "cursor:auto", "claude:claude-haiku-5-5"]) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-pattern-failover-");
  const root = path.join(home, "repo");
  mkdirSync(path.join(root, ".temmo", "teams", "duo"), { recursive: true });
  writeFileSync(path.join(root, ".temmo", "teams", "duo", "team.dot"), TEAM);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex,cursor" }]));
  writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ fallbacks }));
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), TEMMO_PEERS: "claude,codex,cursor", TEMMO_PROJECT: "demo" }), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  return { env, cfg: loadConfig(env) };
}

// A start that refuses the harnesses in `down` and hands out numbered sessions otherwise.
function fakeStart(down = []) {
  const calls = [];
  const start = async (_cfg, options) => {
    calls.push(options);
    if (down.includes(options.harness)) return { status: "failed", detail: `${options.harness} is offline` };
    return { status: "started", session: `${options.harness}#${calls.length.toString(16).padStart(16, "0")}` };
  };
  return { calls, start };
}

test("roleChain puts the role's fallback first, then defaults.json fallbacks, skipping the role's own model and tried ones", () => {
  const role = { id: "pm", harness: "cursor", model: "auto", fallback: "claude:claude-opus-5-5" };
  const chain = roleChain(role, { fallbacks: ["codex:gpt-6.2-sol", "cursor:auto", "claude:claude-opus-5-5", "nonsense"], tried: ["codex:gpt-6.2-sol"] });
  assert.deepEqual(chain.map((item) => item.label), ["claude:claude-opus-5-5"]);
});

test("a role whose first start fails starts on its fallback and the run records the failover", async (t) => {
  const { env, cfg } = await fixture(t);
  const { calls, start } = fakeStart(["cursor"]);
  const started = await startRun(cfg, "duo", "ship one thing", env, { start, models: MODELS, now: () => 1_000_000 });
  assert.equal(started.status, "running");
  assert.deepEqual(calls.map((call) => `${call.harness}:${call.model}`), ["cursor:auto", "claude:claude-opus-5-5"]);
  assert.match(calls[1].prompt, /You run this role on claude:claude-opus-5-5 because cursor:auto could not start/);
  const run = runStatus(cfg, started.id);
  assert.equal(run.instances.pm[0], started.session);
  assert.deepEqual(run.failovers.map(({ role, from, to }) => ({ role, from, to })), [{ role: "pm", from: "cursor:auto", to: "claude:claude-opus-5-5" }]);
});

test("a role whose every start fails fails the run with each reason", async (t) => {
  const { env, cfg } = await fixture(t, ["codex:gpt-6.2-sol"]);
  const { start } = fakeStart(["cursor", "claude", "codex"]);
  const started = await startRun(cfg, "duo", "ship one thing", env, { start, models: MODELS, now: () => 1_000_000 });
  assert.equal(started.status, "failed");
  assert.match(started.detail, /cursor:auto: cursor is offline; claude:claude-opus-5-5: claude is offline; codex:gpt-6.2-sol: codex is offline/);
});

test("failoverRole moves a live role to the next model, and fails the run once the chain is spent", async (t) => {
  const { env, cfg } = await fixture(t, []);
  const first = fakeStart();
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: first.start, models: MODELS, now: () => 1_000_000 });
  const old = started.session;
  assert.deepEqual(await failoverRole(cfg, started.id, "cursor#ffff000000000000", "x", { env, start: first.start }), { status: "ignored", detail: `cursor#ffff000000000000 holds no live role of run ${started.id}` });
  const moved = await failoverRole(cfg, started.id, old, "turn failed: agent not found", { env, start: first.start });
  assert.equal(moved.status, "replaced");
  assert.equal(moved.label, "claude:claude-opus-5-5");
  const run = runStatus(cfg, started.id);
  assert.equal(run.instances.pm[0], moved.session);
  assert.match(first.calls.at(-1).prompt, /You take over this role on claude:claude-opus-5-5 from cursor#.* \(cursor:auto\), which stopped: turn failed: agent not found/);
  const spent = await failoverRole(cfg, started.id, moved.session, "usage limit", { env, start: first.start });
  assert.equal(spent.status, "failed");
  assert.match(spent.detail, /role pm stopped and no fallback started \(claude:claude-opus-5-5: usage limit\)/);
  assert.equal(runStatus(cfg, started.id).status, "failed");
});

const HOUR = 3_600_000;
const limits = { offlineMs: 10 * 60_000, idleMs: 6 * HOUR };
const stuckRun = {
  id: "mwvcx6rw8c8564", status: "running", startedAt: Date.parse("2026-11-26T08:00:00Z"), live: [{ role: "pm", index: 0 }],
  sessions: { pm: "cursor#221ddaed0641e00f" }, instances: { pm: ["cursor#221ddaed0641e00f"] }, handoffs: [],
};

test("a live role idle past the idle limit is stuck, named with its start date, and settles the run", () => {
  const owned = new Map([["cursor#221ddaed0641e00f", { status: "idle", run: null, updatedAt: Date.parse("2026-11-26T08:00:09Z") }]]);
  const now = Date.parse("2026-12-04T00:00:00Z");
  assert.deepEqual(staleRoles(stuckRun, owned, { now, ...limits }).map((item) => [item.role, item.state, item.action]), [["pm", "idle", "fail"]]);
  assert.equal(unsettledLine(stuckRun, owned, { now, ...limits }), "skipped: run mwvcx6rw8c8564 stuck since 2026-11-26T08:00:09.000Z (role pm idle: cursor#221ddaed0641e00f)");
  const fresh = Date.parse("2026-11-26T09:00:00Z");
  assert.deepEqual(staleRoles(stuckRun, owned, { now: fresh, ...limits }).map((item) => item.action), ["wait"]);
  assert.equal(unsettledLine(stuckRun, owned, { now: fresh, ...limits }), "skipped: run mwvcx6rw8c8564 running since 2026-11-26T08:00:00.000Z");
});

test("a live role whose session is gone fails over after the offline limit, and settles the run after the idle limit", () => {
  const owned = new Map([["cursor#221ddaed0641e00f", { status: "ended", updatedAt: stuckRun.startedAt }]]);
  const at = (ms) => staleRoles(stuckRun, owned, { now: stuckRun.startedAt + ms, ...limits })[0].action;
  assert.equal(at(5 * 60_000), "wait");
  assert.equal(at(11 * 60_000), "failover");
  assert.equal(at(7 * HOUR), "fail");
  assert.equal(staleRoles(stuckRun, new Map(), { now: stuckRun.startedAt + 11 * 60_000, ...limits })[0].state, "dead");
  // A turn still producing harness events is not stale; one silent past the idle limit is stuck and settles the run.
  const running = new Map([["cursor#221ddaed0641e00f", { status: "running", run: { id: "r1" }, updatedAt: 0 }]]);
  const now = stuckRun.startedAt + 7 * HOUR;
  assert.deepEqual(staleRoles(stuckRun, running, { now, activity: () => now - 60_000, ...limits }), []);
  assert.deepEqual(staleRoles(stuckRun, running, { now, ...limits }).map((item) => [item.state, item.action]), [["stuck", "fail"]]);
});

test("the scheduled tick names a stuck earlier run instead of skipping silently, and starts when none is unsettled", async (t) => {
  const { env, cfg } = await fixture(t, []);
  const { patternTick } = await import("../lib/pattern-tick.ts");
  const { start } = fakeStart();
  const started = await startRun(cfg, "duo", "tick task", env, { start, models: MODELS, now: () => Date.parse("2026-11-26T08:00:00Z") });
  const runner = { startPattern: async () => ({ status: 201, body: { id: "next0001", status: "running" } }), get: async () => ({ status: 404 }), close: async () => ({ status: 404 }) };
  const line = await patternTick({ cfg, pattern: "duo", task: "tick task", runner, env, now: Date.parse("2026-12-04T00:00:00Z") });
  assert.equal(line, `skipped: run ${started.id} stuck since 2026-11-26T08:00:00.000Z (role pm dead: ${started.session})`);
  assert.equal(await patternTick({ cfg, pattern: "duo", task: "another task", runner, env }), "started: run next0001");
});
