// One scheduled factory tick: the merge sweep, then the factory run unless one is unsettled. Off until defaults.json
// has "factory": true, so the schedule can point here before the operator turns it on.
import { autoDefaults } from "./config.ts";
import { mergeSweep } from "./merge-sweep.ts";
import { patternTick } from "./pattern-tick.ts";
import { openTasks } from "./tasks.ts";
import type { LandRun } from "./land.ts";
import type { Cfg } from "./messaging.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- runner replies are JSON
type Json = any;

export const FACTORY_TASK = "Run the factory: groom the backlog from the CEO direction, build ready tasks in three lanes, blitz every 5 merges.";

/** The lines to log. `root` is the host checkout the sweep runs gh and git in. */
export async function factoryTick({ cfg, root, runner, env = process.env, run, tasks = openTasks(cfg.project, env) }: {
  cfg: Cfg; root: string; runner: Json; env?: NodeJS.ProcessEnv; run?: LandRun; tasks?: Json;
}): Promise<string[]> {
  if (autoDefaults(env)?.factory !== true) return ['skipped: factory is off; set "factory": true in defaults.json to run it'];
  const lines = (await mergeSweep({ cwd: root, tasks, ...(run ? { run } : {}) }))
    .filter((item) => item.action !== "skipped")
    .map((item) => `sweep: #${item.pr} ${item.action}${item.task ? ` (${item.task})` : ""}: ${item.detail}`);
  lines.push(await patternTick({ cfg, pattern: "factory", task: FACTORY_TASK, runner, env }));
  return lines;
}
