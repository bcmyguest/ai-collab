#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
// temmo-bus entry: the local message bus.
// Reads url/token from defaults.json (or TEMMO_BUS_* env), serves Postgres-backed events on loopback,
// and prunes past retention hourly. Sandboxes reach it through host.openshell.internal.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import path from "node:path";
import { configDir, listProjects, loadProjects, stateDir } from "../lib/config.ts";
import { DEFAULT_RETENTION_MS, openBus, resolveBusStoreKind } from "../lib/bus.ts";
import { hostAgentDirectory } from "../lib/agents-route.ts";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgPasswordFile, pgReachable, pgUrl } from "../lib/postgres.ts";
import { listOwned, listSessions } from "../lib/sessions/registry.ts";
import { threadSessionsOf } from "../lib/threads.ts";
import { ensureOperatorToken } from "../lib/operator-token.ts";

function busToken(env) {
  if (env.TEMMO_BUS_TOKEN !== undefined) return env.TEMMO_BUS_TOKEN.trim();
  let file = env.TEMMO_BUS_TOKEN_FILE;
  if (!file) {
    try {
      const defaults = JSON.parse(readFileSync(path.join(configDir(env), "defaults.json"), "utf8"));
      if (typeof defaults.tokenFile === "string") file = defaults.tokenFile;
    } catch { /* no defaults.json */ }
  }
  if (!file) return "";
  try { return readFileSync(file, "utf8").trim(); } catch { return ""; }
}

function busDefaults(env) {
  try {
    return JSON.parse(readFileSync(path.join(configDir(env), "defaults.json"), "utf8"));
  } catch {
    return {};
  }
}

function busPort(env) {
  if (env.TEMMO_BUS_PORT) return Number(env.TEMMO_BUS_PORT);
  try {
    const defaults = JSON.parse(readFileSync(path.join(configDir(env), "defaults.json"), "utf8"));
    if (typeof defaults.url === "string") return new URL(defaults.url).port ? Number(new URL(defaults.url).port) : 8794;
  } catch { /* no defaults.json */ }
  return 8794;
}

/** The thread backfill (docs/threads.md): every registered project's unassigned sessions get a thread. Idempotent. */
export async function backfillThreads(threads, env, log) {
  const roots = new Map(listProjects(env).map((entry) => [entry.project, entry.root]));
  for (const cfg of loadProjects(env, { host: "operator" })) {
    const root = roots.get(cfg.project) || "";
    try {
      const sessions = threadSessionsOf({ sessions: listSessions(cfg), owned: listOwned(cfg), root });
      const { assigned, created, retitled } = await threads.sync({ project: cfg.project, root, sessions });
      if (assigned.length) log(`threads: ${cfg.project}: ${assigned.length} session(s) assigned, ${created} thread(s) created`);
      if (retitled) log(`threads: ${cfg.project}: ${retitled} thread(s) renamed from their lead session`);
    } catch (error) {
      log(`threads: ${cfg.project}: backfill failed: ${error.message}`);
    }
  }
}

export async function main(env = process.env, { err = process.stderr } = {}) {
  const log = (message) => err.write(`temmo-bus: ${message}\n`);
  const token = busToken(env);
  if (!token) {
    log("no token: set tokenFile in defaults.json, or TEMMO_BUS_TOKEN / TEMMO_BUS_TOKEN_FILE");
    return 1;
  }
  // Only the UI server reads this file; an event it publishes is stamped verified (docs/security.md#operator-verified-messages).
  let operatorToken;
  try { operatorToken = ensureOperatorToken(env); } catch (error) {
    log(`operator token: ${error.message}`);
    return 1;
  }
  const dataDir = env.TEMMO_BUS_DATA || path.join(stateDir(env), "bus");
  const retentionMs = Number(env.TEMMO_BUS_RETENTION_HOURS ? Number(env.TEMMO_BUS_RETENTION_HOURS) * 3_600_000 : DEFAULT_RETENTION_MS);
  let kind;
  try { kind = resolveBusStoreKind(env, busDefaults(env)); } catch (error) {
    log(error.message);
    return 1;
  }
  const pgAt = `${env.TEMMO_PG_HOST || "127.0.0.1"}:${env.TEMMO_PG_PORT || "5432"}`;
  const noPostgres = (why) => log(`${why}; the bus stores events in Postgres: run \`temmo postgres up\`, then restart temmo-bus`);
  // Checked before pgUrl, which would create a fresh password that the running container does not know.
  if (!existsSync(pgPasswordFile(env))) {
    noPostgres(`no Postgres password at ${pgPasswordFile(env)}`);
    return 1;
  }
  if (!(await pgReachable(env))) {
    noPostgres(`no Postgres on ${pgAt}`);
    return 1;
  }
  let store;
  try {
    store = await openPostgresBusStore({ url: pgUrl(env), filesDir: path.join(dataDir, "files"), retentionMs, log });
  } catch (error) {
    noPostgres(`Postgres on ${pgAt} refused the bus store: ${error.message}`);
    return 1;
  }
  if (store.threads) await backfillThreads(store.threads, env, log);
  const bus = openBus({ token, operatorToken, baseUrl: env.TEMMO_BUS_BASE_URL || "", store, directory: hostAgentDirectory(env), tasks: { env } });
  const port = busPort(env);
  const url = await bus.listen(port, "127.0.0.1");
  const prune = async () => { try { const { events, files } = await bus.prune(); if (events || files) log(`pruned ${events} event(s), ${files} file(s)`); } catch (error) { log(`prune failed: ${error.message}`); } };
  await prune();
  const timer = setInterval(prune, 3_600_000);
  timer.unref?.();
  log(`listening on ${url}; store ${kind}; data ${dataDir}; retention ${Math.round(retentionMs / 3_600_000)}h`);
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await bus.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = await main();
