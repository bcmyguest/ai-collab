#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
// temmo-runner entry: loads projects and adapters, recovers durable sessions, serves the control socket.
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { loadProjects, stateDir, autoDefaults, autoDeployEnabled } from "../lib/config.ts";
import { autoDeployEntry, readLastDeploy, restartNote } from "../lib/land.ts";
import { HARNESSES } from "./contract.ts";
import { openWorkflows } from "../lib/workflows.ts";
import { pgUrl } from "../lib/postgres.ts";
import { createRunner } from "./runner.ts";
import { listenControl, runnerSocket } from "./control.ts";
import { loadSchedules, registerSchedules } from "./schedules.ts";
import { reflectEnabled, reflectEveryMs, reflectTick, SWEEP_STEP } from "../lib/reflect.ts";
import { startTaskWakes } from "./task-wake.ts";
import { acquireLock } from "./lock.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The durable log path: TEMMO_RUNNER_DB, else <state dir>/runner.db. */
export const runnerDb = (env = process.env) => env.TEMMO_RUNNER_DB || join(stateDir(env), "runner.db");

/** Imports runner/adapters/<harness>.ts (.js in the built package, else .mjs) for each name; a missing module is skipped and reported. */
export async function loadAdapters(names, { dir = join(HERE, "adapters"), env = process.env, log = () => {} } = {}) {
  const adapters = new Map();
  for (const harness of names) {
    if (!HARNESSES.includes(harness)) { log(`unknown harness ${harness}`); continue; }
    let factory;
    try {
      const file = [".ts", ".js"].map((ext) => join(dir, harness + ext)).find((path) => existsSync(path)) ?? join(dir, `${harness}.mjs`);
      ({ default: factory } = await import(pathToFileURL(file).href));
    } catch (error) {
      if (error.code === "ERR_MODULE_NOT_FOUND") { log(`no ${harness} adapter yet`); continue; }
      throw error;
    }
    const adapter = factory({ env, stateDir: stateDir(env) });
    if (adapter?.harness !== harness) throw new Error(`adapters/${harness}.mjs returned no ${harness} adapter`);
    adapters.set(harness, adapter);
  }
  return adapters;
}

/** Runs the service until SIGTERM or SIGINT. */
export async function main(env = process.env) {
  const log = (message) => process.stderr.write(`temmo-runner: ${message}\n`);
  // "runner" names only the base config; sessions publish as their harness.
  const projects = loadProjects(env, { host: "runner" });
  if (!projects.length) log("no enabled project; serving the control socket only");
  const names = env.TEMMO_RUNNER_HARNESSES === "none" ? [] : String(env.TEMMO_RUNNER_HARNESSES || HARNESSES.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const adapters = await loadAdapters(names, { dir: env.TEMMO_RUNNER_ADAPTER_DIR || join(HERE, "adapters"), env, log });
  const db = runnerDb(env);
  mkdirSync(dirname(db), { recursive: true, mode: 0o700 });
  const release = acquireLock(join(dirname(db), "runner.lock"));
  let durable;
  let runner;
  let control;
  try {
    // "dbos" runs the workflows on Postgres (temmo postgres up); the sqlite durable log stays the default.
    const engine = env.TEMMO_WORKFLOW_ENGINE || autoDefaults(env)?.workflowEngine || "sqlite";
    durable = await openWorkflows({ engine, file: db, log, ...(engine === "dbos" ? { pgUrl: pgUrl(env) } : {}) });
    // Registered before boot so PENDING ticks recover with the sessions; invalid entries are reported, not fatal.
    const { entries: configured, errors } = loadSchedules(env);
    // The auto-deploy schedule exists only when autoDeploy is on (TEMMO_AUTO_DEPLOY or defaults.json).
    const entries = autoDeployEnabled(env) ? [...configured, autoDeployEntry()] : configured;
    for (const error of errors) log(`schedule skipped: ${error}`);
    const schedules = registerSchedules(durable, entries, { env, log });
    // The Harness² reflector sweeps ended sessions into the lesson library (lib/reflect.ts, docs/harness-improvement.md).
    if (reflectEnabled(env)) {
      durable.scheduled("reflect", { everyMs: reflectEveryMs(env), firstStep: SWEEP_STEP }, reflectTick({ env, log }));
      schedules.push("reflect");
    }
    runner = createRunner({ projects, adapters, durable, env, log, scheduleErrors: errors, scheduleEntries: entries });
    const recovered = await runner.boot();
    // Serve the socket before any tick can start, so a failed bind starts nothing.
    control = await listenControl(runner, runnerSocket(env));
    await durable.startSchedules();
    startTaskWakes(entries, runner, { env, log });
    // The deploy that restarted this runner never sees its own tick logged; the new runner reports the restart.
    let note = null;
    try { note = restartNote(readLastDeploy(env), Date.now()); } catch { /* an unreadable record names no restart */ }
    if (note) log(note);
    log(`listening on ${control.path}; adapters ${[...adapters.keys()].join(", ") || "none"}; recovered ${recovered.length} session(s); schedules ${schedules.join(", ") || "none"}`);
  } catch (error) {
    await control?.close();
    if (runner) await runner.stop();
    else await durable?.close();
    release();
    throw error;
  }
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await control.close();
    await runner.stop();
    release();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
