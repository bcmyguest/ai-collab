// Concurrency limits: the "concurrency" object and the "fallbacks" chain in defaults.json, read field by field.
// docs/configuration.md#concurrency names each key. A missing key keeps the behaviour from before the key existed (one
// factory run, three lanes, no team-run or start cap); an invalid one falls back to its default
// and is reported, so a typo never widens a limit. The runner applies them: lib/factory-tick.ts (factoryRuns),
// runner startPattern (teamRuns, lanes) and lib/start-queue.ts (starts).
import { autoDefaults, configDir } from "./config.ts";
import { formatHarnessModel, parseHarnessModel } from "./harness.ts";
import { configuredFallbacks } from "./pattern-runs.ts";
import { SPAWN_MAX_CHILDREN, SPAWN_MAX_DEPTH } from "./spawn.ts";
import { copyFileSync, constants, readFileSync } from "node:fs";
import path from "node:path";
import { withLockSync, writeFileAtomic } from "./store.ts";

export type Concurrency = {
  /** Factory runs unsettled at once. */
  factoryRuns: number;
  /** Team (pattern) runs unsettled at once in a project; null: no cap. */
  teamRuns: number | null;
  /** Feature lanes in one factory run. */
  lanes: number;
  /** Live sessions per "harness" or "harness:model"; a missing key has no cap. */
  starts: Record<string, number>;
};
export type ConcurrencyKey = keyof Concurrency;
/** A parsed "concurrency" value: the limits, the fields set validly, and one line per invalid field. */
export type ParsedConcurrency = { value: Concurrency; set: ConcurrencyKey[]; problems: string[] };

export const CONCURRENCY_DEFAULTS: Concurrency = { factoryRuns: 1, teamRuns: null, lanes: 3, starts: {} };
export const CONCURRENCY_RANGES = { factoryRuns: [1, 8], teamRuns: [1, 32], lanes: [1, 8], starts: [1, 32] } as const;
const KEYS = Object.keys(CONCURRENCY_DEFAULTS) as ConcurrencyKey[];

function inRange(value: unknown, [min, max]: readonly [number, number]): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/**
 * The limits a defaults.json "concurrency" value sets, each invalid field replaced by its default, and one problem line per
 * invalid field. `set` lists the fields the value set validly.
 */
export function parseConcurrency(raw: unknown): ParsedConcurrency {
  const value: Concurrency = { ...CONCURRENCY_DEFAULTS, starts: {} };
  const set: ConcurrencyKey[] = [];
  const problems: string[] = [];
  if (raw === undefined || raw === null) return { value, set, problems };
  if (typeof raw !== "object" || Array.isArray(raw)) return { value, set, problems: ["concurrency must be an object"] };
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) if (!KEYS.includes(key as ConcurrencyKey)) problems.push(`concurrency.${key} is not a known limit`);
  for (const key of ["factoryRuns", "lanes"] as const) {
    if (given[key] === undefined) continue;
    const [min, max] = CONCURRENCY_RANGES[key];
    if (inRange(given[key], CONCURRENCY_RANGES[key])) { value[key] = given[key]; set.push(key); } else problems.push(`concurrency.${key} must be a whole number from ${min} to ${max}`);
  }
  if (given.teamRuns !== undefined) {
    const [min, max] = CONCURRENCY_RANGES.teamRuns;
    if (given.teamRuns === null || inRange(given.teamRuns, CONCURRENCY_RANGES.teamRuns)) { value.teamRuns = given.teamRuns; set.push("teamRuns"); }
    else problems.push(`concurrency.teamRuns must be null (no cap) or a whole number from ${min} to ${max}`);
  }
  if (given.starts !== undefined) {
    if (!given.starts || typeof given.starts !== "object" || Array.isArray(given.starts)) problems.push("concurrency.starts must map harness or harness:model to a number");
    else {
      const [min, max] = CONCURRENCY_RANGES.starts;
      for (const [label, limit] of Object.entries(given.starts)) {
        const parsed = parseHarnessModel(label);
        if (!parsed) problems.push(`concurrency.starts "${label}" is not a harness or harness:model`);
        else if (!inRange(limit, CONCURRENCY_RANGES.starts)) problems.push(`concurrency.starts "${label}" must be a whole number from ${min} to ${max}`);
        else value.starts[formatHarnessModel(parsed)] = limit;
      }
      if (Object.keys(value.starts).length) set.push("starts");
    }
  }
  return { value, set, problems };
}

/** The problem lines of a defaults.json "fallbacks" value: each entry must be a harness or harness:model, as roleChain reads it. */
export function fallbackProblems(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return ["fallbacks must be a list of harness or harness:model"];
  return raw.flatMap((item, index) => {
    return parseHarnessModel(item) ? [] : [`fallbacks[${index}] ${JSON.stringify(item)} is not a harness or harness:model`];
  });
}

/** The configured limits, with today's defaults for anything missing or invalid. */
export function concurrencyLimits(env: NodeJS.ProcessEnv = process.env): Concurrency {
  return parseConcurrency(autoDefaults(env)?.concurrency).value;
}

/** The factory pattern's roles whose count is the lane count: the lanes and the child feature run each lane calls. */
const LANE_ROLES = new Set(["lane", "feature"]);

/** The pattern to run: the factory's lane and feature roles take concurrency.lanes (default 3, the built-in team file's count). */
export function lanesFor<P extends { name: string; roles: { id: string; count?: number }[] }>(pattern: P, env: NodeJS.ProcessEnv = process.env): P {
  if (pattern.name !== "factory") return pattern;
  const { lanes } = concurrencyLimits(env);
  return { ...pattern, roles: pattern.roles.map((role) => (LANE_ROLES.has(role.id) ? { ...role, count: lanes } : role)) };
}

/** What the Concurrency sheet shows: every limit and where it came from. */
export function concurrencyView(env: NodeJS.ProcessEnv = process.env) {
  const defaults = autoDefaults(env);
  const { value, set, problems } = parseConcurrency(defaults?.concurrency);
  return {
    file: path.join(configDir(env), "defaults.json"),
    exists: defaults !== null,
    limits: value,
    set,
    fallbacks: configuredFallbacks(env),
    spawn: { children: SPAWN_MAX_CHILDREN, depth: SPAWN_MAX_DEPTH },
    problems: [...problems, ...fallbackProblems(defaults?.fallbacks)],
  };
}

/** A refused concurrency write: status is the HTTP status, problems the parse lines when the value was invalid. */
export class ConcurrencyWriteError extends Error {
  status: number;
  problems: string[];
  constructor(status: number, message: string, problems: string[] = []) {
    super(message);
    this.status = status;
    this.problems = problems;
  }
}

/** What writeConcurrency did: the file, its backup (null when it created the file), and the value now under "concurrency". */
export type ConcurrencyWrite = { file: string; backup: string | null; concurrency: Partial<Concurrency> };

/** Copies file to <file>.bak-<unix seconds>, or .bak-<unix seconds>-<n> when that name is taken; returns the backup path. */
function backup(file: string, now: number): string {
  const stamp = Math.floor(now / 1000);
  for (let n = 0; ; n++) {
    const target = `${file}.bak-${stamp}${n ? "-" + n : ""}`;
    try {
      copyFileSync(file, target, constants.COPYFILE_EXCL);
      return target;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

/**
 * Replaces the "concurrency" key of defaults.json with raw, leaving every other key as it was. raw must parse with no
 * problem; only the fields it sets are written. The old file is copied to <file>.bak-<unix seconds> first, and the new one
 * lands through a temp file and a rename under the file's lock. A missing defaults.json is created and needs no backup;
 * one that is not a JSON object is refused, since rewriting it would drop whatever it holds.
 */
export function writeConcurrency(raw: unknown, env: NodeJS.ProcessEnv = process.env, now = Date.now()): ConcurrencyWrite {
  const { value, set, problems } = parseConcurrency(raw);
  if (raw === undefined || raw === null || problems.length) throw new ConcurrencyWriteError(400, problems.length ? "defaults.json was not changed: " + problems.join("; ") : "concurrency must be an object", problems);
  const concurrency = Object.fromEntries(set.map((key) => [key, value[key]])) as Partial<Concurrency>;
  const file = path.join(configDir(env), "defaults.json");
  const locked = withLockSync(file, () => {
    let text: string | null = null;
    try { text = readFileSync(file, "utf8"); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
    let current: Record<string, unknown> = {};
    if (text !== null) {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { parsed = undefined; }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ConcurrencyWriteError(409, `${file} is not a JSON object; fix it by hand first`);
      current = parsed as Record<string, unknown>;
    }
    const saved = text === null ? null : backup(file, now);
    writeFileAtomic(file, JSON.stringify({ ...current, concurrency }, null, 2) + "\n");
    return saved;
  });
  if (!locked.locked) throw new ConcurrencyWriteError(409, `${file} is busy; retry`);
  return { file, backup: locked.value, concurrency };
}
