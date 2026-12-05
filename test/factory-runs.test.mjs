// concurrency.factoryRuns, teamRuns and lanes: the factory tick starts runs up to factoryRuns, runs that share the backlog
// never take the same task, the runner caps team runs, and the factory's lanes take their count from defaults.json.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { factoryTick, FACTORY_TASK } from "../lib/factory-tick.ts";
import { lanesFor } from "../lib/concurrency.ts";
import { getPattern } from "../lib/catalog/patterns.ts";
import { addTask, taskStoreFile, writeStore, createFileBackend } from "../lib/tasks.ts";
import { updateTask } from "../lib/surfaces/task-view.ts";
import { tempDir } from "./helpers/tmp.mjs";

const MISSION = "MISSION.md";
const TASK = `${FACTORY_TASK} Mission file: ${MISSION}.`;
// No open PRs: the merge sweep does nothing and the tick goes straight to the factory run.
const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
const noPrs = async (file, argv) => ({ status: 0, stdout: file === "git" && argv[0] === "show" ? POLICY : file === "gh" && argv[1] === "list" ? "[]" : "", stderr: "" });
const tasks = { list: () => [], update: async () => ({}) };

function setup(t, concurrency) {
  const home = tempDir(t, "temmo-factory-runs-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "xstate"), TEMMO_STATE_DIR: join(home, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ factory: true, ...(concurrency ? { concurrency } : {}) }));
  const root = join(home, "repo");
  mkdirSync(root);
  writeFileSync(join(root, MISSION), "# Mission\n");
  const runs = join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(runs, { recursive: true });
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  let next = 0;
  const started = [];
  const runner = {
    startPattern: async (input) => {
      const id = `fac${String(++next).padStart(4, "0")}`;
      started.push(input);
      // The runner writes the run file as the run starts; the next tick sees it unsettled.
      writeFileSync(join(runs, `${id}.json`), JSON.stringify({ id, pattern: "factory", task: input.task, status: "running", active: "pm", startedAt: Date.now(), definition: { roles: [{ id: "pm" }], handoffs: [] }, sessions: {}, instances: {}, live: [] }));
      return { status: 201, body: { id, status: "running" } };
    },
    get: async () => ({ status: 404 }), close: async () => ({ status: 404 }),
  };
  const tick = () => factoryTick({ cfg, root, runner, env, run: noPrs, tasks });
  return { env, cfg, runner, started, tick };
}

test("the default config behaves as before: one factory run at a time", async (t) => {
  const { tick, started } = setup(t);
  assert.deepEqual(await tick(), ["started: run fac0001"]);
  const [skipped] = await tick();
  assert.match(skipped, /^skipped: run fac0001 running since /);
  assert.equal(started.length, 1);
  assert.equal(started[0].task, TASK);
});

test("factoryRuns=2 starts a second run beside the first, then waits", async (t) => {
  const { tick, started } = setup(t, { factoryRuns: 2 });
  assert.deepEqual(await tick(), ["started: run fac0001"]);
  assert.deepEqual(await tick(), ["started: run fac0002 beside fac0001"]);
  const [skipped] = await tick();
  assert.deepEqual(skipped.split("; ").map((line) => /^skipped: run (fac\d+) running since /.exec(line)?.[1]).sort(), ["fac0001", "fac0002"]);
  assert.equal(started.length, 2);
});

test("two factory runs with factoryRuns=2 never take the same task: one lane's claim wins, the other is refused", async (t) => {
  const { tick, env } = setup(t, { factoryRuns: 2 });
  await tick();
  await tick();
  const file = taskStoreFile("demo", env);
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "ready", title: "Ready", status: "decided" }, 1);
  writeStore(file, doc);
  // One lane of each run, racing for the first decided task as the lane prompt tells them to.
  const lanes = ["claude#0123456789abcdef", "claude#fedcba9876543210"];
  const claim = (address) => updateTask({ project: "demo", peer: "claude", session: address.split("#")[1] }, { id: "ready", owner: address, status: "building" }, env);
  for (let round = 0; round < 20; round++) {
    writeStore(file, doc);
    const outcomes = await Promise.allSettled(lanes.map(claim));
    assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1, `round ${round}: exactly one lane holds the task`);
    const refused = outcomes.find((o) => o.status === "rejected");
    assert.match(refused.reason.message, /claimed by claude#/);
    assert.ok(lanes.includes(createFileBackend(file).get("ready").owner));
  }
});

test("the factory's lanes and feature runs take concurrency.lanes; other patterns keep their counts", (t) => {
  const cfg = { project: "demo", root: tempDir(t, "temmo-lanes-"), peers: ["claude", "codex", "cursor"] };
  const counts = (pattern) => Object.fromEntries(pattern.roles.filter((role) => ["lane", "feature"].includes(role.id)).map((role) => [role.id, role.count]));
  const { env: defaults } = setup(t);
  const factory = getPattern(cfg, "factory", defaults);
  assert.deepEqual(counts(lanesFor(factory, defaults)), { lane: 3, feature: 3 }, "the default is the built-in team file's three");
  const { env: two } = setup(t, { lanes: 2 });
  assert.deepEqual(counts(lanesFor(factory, two)), { lane: 2, feature: 2 });
  const feature = getPattern(cfg, "feature", two);
  assert.equal(lanesFor(feature, two), feature);
});
