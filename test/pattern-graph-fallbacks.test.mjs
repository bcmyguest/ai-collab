// A team's graph `fallbacks` replaces defaults.json `fallbacks`, and a start that fails on a not-ready sandbox retries its own model once.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { DotError, parseDot, serializeDot } from "../lib/catalog/dot.ts";
import { patternFromTeam, teamFromPattern, validatePattern, withExtras } from "../lib/catalog/pattern-model.ts";
import { loadConfig } from "../lib/config.ts";
import { failoverRole, roleChain, runStatus, startRun } from "../lib/pattern-runs.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const OPUS = "claude:claude-opus-5-5";
const HAIKU = "claude:claude-haiku-5-5";
const CLAUDE_ONLY = `${OPUS},${HAIKU}`;
const MODELS = { claude: ["claude-haiku-5-5", "claude-opus-5-5"], codex: ["gpt-6.2-sol"], cursor: ["auto"] };
const DEFAULT_CHAIN = ["codex:gpt-6.2-sol", "cursor:auto", HAIKU];
const TEAM = `digraph "duo" {
  graph [fallbacks="${CLAUDE_ONLY}"];
  pm [agent="${OPUS}", prompt="Plan."];
  engineer [agent="${HAIKU}", prompt="Build."];
  pm -> engineer [on="go", required=true];
  engineer -> done [on="built", required=true];
}`;
const NOT_READY = "openshell sandbox upload failed: code: 'The system is not in a state required for the operation's execution', message: \"sandbox is not ready\"";

async function fixture(t, team = TEAM) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-graph-fallbacks-");
  const root = path.join(home, "repo");
  mkdirSync(path.join(root, ".ai-collab", "teams", "duo"), { recursive: true });
  writeFileSync(path.join(root, ".ai-collab", "teams", "duo", "team.dot"), team);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex,cursor" }]));
  writeFileSync(path.join(home, ".config", "ai-collab", "defaults.json"), JSON.stringify({ fallbacks: DEFAULT_CHAIN }));
  const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), AI_COLLAB_PEERS: "claude,codex,cursor", AI_COLLAB_PROJECT: "demo" }), HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
  return { env, cfg: loadConfig(env) };
}

// A start that refuses each label in `down`, fails the next `notReady` starts with the sandbox-not-ready error, and hands out numbered sessions otherwise.
function fakeStart({ down = [], notReady = 0 } = {}) {
  const calls = [];
  let pending = notReady;
  const start = async (_cfg, options) => {
    const label = `${options.harness}:${options.model}`;
    calls.push(label);
    if (pending > 0) { pending -= 1; return { status: "failed", detail: NOT_READY }; }
    if (down.includes(label)) return { status: "failed", detail: `${label} is out of usage` };
    return { status: "started", session: `${options.harness}#${calls.length.toString(16).padStart(16, "0")}` };
  };
  return { calls, start };
}

test("graph fallbacks parses, validates each model, and round-trips through the writer and the pattern shape", () => {
  const team = parseDot(TEAM);
  assert.deepEqual(team.fallbacks, [OPUS, HAIKU]);
  const text = serializeDot(team);
  assert.match(text, /graph \[fallbacks="claude:claude-opus-5-5,claude:claude-haiku-5-5"\];/);
  assert.deepEqual(parseDot(text).fallbacks, [OPUS, HAIKU]);
  const pattern = withExtras(validatePattern(patternFromTeam(team)), team);
  assert.deepEqual(pattern.fallbacks, [OPUS, HAIKU]);
  assert.deepEqual(parseDot(serializeDot(teamFromPattern(pattern))).fallbacks, [OPUS, HAIKU]);
  assert.equal(parseDot(TEAM.replace(/ {2}graph.*\n/, "")).fallbacks, undefined);
  assert.throws(() => parseDot(TEAM.replace(CLAUDE_ONLY, `${OPUS},nope:x`)), (error) => error instanceof DotError && error.line === 2 && /agent harness must be one of/.test(error.message));
  assert.throws(() => parseDot(TEAM.replace(CLAUDE_ONLY, " , ")), (error) => error instanceof DotError && /fallbacks needs at least one/.test(error.message));
});

test("roleChain with a graph chain moves Opus to Haiku and Haiku to Opus, after the role's own fallback", () => {
  assert.deepEqual(roleChain({ id: "pm", harness: "claude", model: "claude-opus-5-5" }, { fallbacks: [OPUS, HAIKU] }).map((item) => item.label), [HAIKU]);
  assert.deepEqual(roleChain({ id: "eng", harness: "claude", model: "claude-haiku-5-5" }, { fallbacks: [OPUS, HAIKU] }).map((item) => item.label), [OPUS]);
  assert.deepEqual(roleChain({ id: "pm", harness: "cursor", model: "auto", fallback: "codex:gpt-6.2-sol" }, { fallbacks: [OPUS, HAIKU] }).map((item) => item.label), ["codex:gpt-6.2-sol", OPUS, HAIKU]);
});

test("the factory, feature, blitz and release templates fall back on Claude Opus and Haiku only", () => {
  for (const name of ["factory", "feature", "blitz", "release"]) {
    const team = parseDot(readFileSync(new URL(`../lib/team-templates/${name}/team.dot`, import.meta.url), "utf8"));
    assert.deepEqual(team.fallbacks, [OPUS, HAIKU], name);
  }
});

test("a failover trace on a team with graph fallbacks stays on Claude even though defaults.json lists codex and cursor", async (t) => {
  const { env, cfg } = await fixture(t);
  const { calls, start } = fakeStart({ down: [OPUS] });
  const started = await startRun(cfg, "duo", "ship one thing", env, { start, models: MODELS, now: () => 1_000_000 });
  assert.equal(started.status, "running");
  assert.deepEqual(calls, [OPUS, HAIKU]);
  assert.deepEqual(runStatus(cfg, started.id).failovers.map(({ from, to }) => `${from} -> ${to}`), [`${OPUS} -> ${HAIKU}`]);
  const spent = await failoverRole(cfg, started.id, started.session, "turn failed: usage limit", { env, start });
  assert.equal(spent.status, "failed");
  assert.deepEqual(calls, [OPUS, HAIKU]);
  assert.equal(runStatus(cfg, started.id).status, "failed");
});

test("a team without graph fallbacks keeps the defaults.json chain", async (t) => {
  const { env, cfg } = await fixture(t, TEAM.replace(/ {2}graph.*\n/, ""));
  const { calls, start } = fakeStart({ down: [OPUS] });
  const started = await startRun(cfg, "duo", "ship one thing", env, { start, models: MODELS, now: () => 1_000_000 });
  assert.equal(started.status, "running");
  assert.deepEqual(calls, [OPUS, "codex:gpt-6.2-sol"]);
});

test("a start that fails on a not-ready sandbox retries the same model once before the chain", async (t) => {
  const { env, cfg } = await fixture(t);
  const once = fakeStart({ notReady: 1 });
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: once.start, models: MODELS, now: () => 1_000_000 });
  assert.equal(started.status, "running");
  assert.deepEqual(once.calls, [OPUS, OPUS]);
  assert.equal(runStatus(cfg, started.id).failovers, undefined);
});

test("a not-ready start that fails again moves down the chain with both reasons", async (t) => {
  const { env, cfg } = await fixture(t);
  const twice = fakeStart({ notReady: 3 });
  const started = await startRun(cfg, "duo", "ship one thing", env, { start: twice.start, models: MODELS, now: () => 1_000_000 });
  assert.equal(started.status, "failed");
  assert.deepEqual(twice.calls, [OPUS, OPUS, HAIKU]);
  assert.match(started.detail, /claude:claude-opus-5-5: .*sandbox is not ready.*; retry: .*sandbox is not ready.*; claude:claude-haiku-5-5: .*sandbox is not ready/);
});
