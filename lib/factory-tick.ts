// One scheduled factory tick: the merge sweep, then a new factory run while fewer than concurrency.factoryRuns are
// unsettled (default 1). Runs share one backlog; a lane's claim (lib/tasks.ts claimTask) keeps two runs off one task.
// Off until defaults.json has "factory": true, so the schedule can point here before the operator turns it on.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { autoDefaults } from "./config.ts";
import { concurrencyLimits } from "./concurrency.ts";
import { repoDir } from "./names.ts";
import { mergeSweep } from "./merge-sweep.ts";
import { sendMessage } from "./messaging.ts";
import { runStatus } from "./pattern-runs.ts";
import { patternTick } from "./pattern-tick.ts";
import { openTasks } from "./tasks.ts";
import type { LandRun } from "./land.ts";
import type { Cfg } from "./messaging.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- runner replies are JSON
type Json = any;

export const FACTORY_TASK = "Run the factory: groom the backlog from the CEO direction, build ready tasks in three lanes, blitz every 5 merges.";

/** The repo-relative factory.json: under .temmo, or the old .ai-collab while setup has not moved it. */
export function factoryConfig(root: string): string {
  return `${basename(repoDir(root))}/factory/factory.json`;
}
export const DEFAULT_MISSION = "MISSION.md";

/** The repo's mission file, repo-relative: factory.json "mission", else MISSION.md. Throws on a path that leaves the repo. */
export function missionPath(root: string): string {
  const config = factoryConfig(root);
  const file = join(root, config);
  const mission = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).mission ?? DEFAULT_MISSION : DEFAULT_MISSION;
  if (typeof mission !== "string" || !mission || mission.startsWith("/") || mission.split("/").includes("..")) throw new Error(`${config} mission must be a repo-relative path`);
  return mission;
}

/** A pattern run file, or undefined when it is missing or unreadable, so its PR has no trusted reviewer. */
function readRun(cfg: Cfg, id: string): Json | undefined {
  try { return runStatus(cfg, id); } catch { return undefined; }
}

/** The lines to log. `root` is the host checkout the sweep runs gh and git in. */
export async function factoryTick({ cfg, root, runner, env = process.env, run, tasks = openTasks(cfg.project, env) }: {
  cfg: Cfg; root: string; runner: Json; env?: NodeJS.ProcessEnv; run?: LandRun; tasks?: Json;
}): Promise<string[]> {
  if (autoDefaults(env)?.factory !== true) return ['skipped: factory is off; set "factory": true in defaults.json to run it'];
  const mission = missionPath(root);
  if (!existsSync(join(root, mission))) return [`skipped: no mission file ${mission}; write the product vision there or set "mission" in ${factoryConfig(root)}`];
  // Under the operator's address the sweep's notice reads as a system message, never as the operator's words.
  const notify = async (address: string, text: string) => { await sendMessage(cfg, address, text, cfg.peer === "operator" ? { system: true } : {}); };
  const lines = (await mergeSweep({ cwd: root, tasks, runOf: (id) => readRun(cfg, id), notify, ...(run ? { run } : {}) }))
    .filter((item) => item.action !== "skipped")
    .map((item) => `sweep: #${item.pr} ${item.action}${item.task ? ` (${item.task})` : ""}: ${item.detail}`);
  lines.push(await patternTick({ cfg, pattern: "factory", task: `${FACTORY_TASK} Mission file: ${mission}.`, runner, env, limit: concurrencyLimits(env).factoryRuns }));
  return lines;
}
