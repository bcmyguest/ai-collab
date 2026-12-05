// One scheduled tick of a pattern: start a run unless an earlier run of the same pattern and task is unsettled.
// A skip names the run, and a stuck one says since when, so a stalled schedule never logs a bare success.
import { setTimeout as delay } from "node:timers/promises";
import { listRuns } from "./pattern-runs.ts";
import { stallLimits, unsettledLine } from "./pattern-stall.ts";
import { isProjectPaused } from "./project-pause.ts";
import { listOwned } from "./sessions/registry.ts";
import type { Cfg } from "./messaging.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- run files, owned records and runner replies are JSON
type Json = any;
type Runner = {
  startPattern(input: Json): Promise<{ status: number; body: Json }>;
  get(address: string): Promise<{ status: number; body: Json }>;
  close(address: string): Promise<{ status: number; body: Json }>;
};

// Idle role sessions of a finished or failed run are closed before the next run starts, so their sandboxes are released.
async function closeFinishedRoles(runs: Json[], owned: Json[], runner: Runner): Promise<void> {
  const finished = new Set(runs.filter((run) => run.status === "done" || run.status === "failed").map((run) => run.id));
  for (const session of owned.filter((item) => item.status === "idle" && finished.has(item.patternRun))) {
    const current = await runner.get(session.address);
    if (current.status !== 200 || current.body.status !== "idle") continue;
    const closed = await runner.close(session.address);
    if (closed.status !== 200) throw Error(`could not close ${session.address} of finished run ${session.patternRun}`);
    let ended = closed.body.status === "ended";
    for (let attempt = 0; !ended && attempt < 40; attempt++) {
      await delay(1000);
      ended = (await runner.get(session.address)).body?.status === "ended";
    }
    if (!ended) throw Error(`${session.address} of finished run ${session.patternRun} is still closing`);
  }
}

/** Runs one tick and returns the line to log. `check` reports the state as JSON and starts nothing. */
export async function patternTick({ cfg, pattern, task, runner, env = process.env, now = Date.now(), check = false }: {
  cfg: Cfg; pattern: string; task: string; runner: Runner; env?: NodeJS.ProcessEnv; now?: number; check?: boolean;
}): Promise<string> {
  const runs = listRuns(cfg).filter((run: Json) => run.pattern === pattern && run.task === task);
  const ownedList = listOwned(cfg) as Json[];
  const owned = new Map(ownedList.map((record) => [record.address, record]));
  const unsettled = runs.find((run: Json) => run.status === "running" || run.status === "suspended");
  const paused = isProjectPaused(cfg);
  if (check) return JSON.stringify({ project: cfg.project, pattern, paused, unsettled: unsettled?.id ?? null, ...(unsettled ? { line: unsettledLine(unsettled, owned, { now, ...stallLimits(env) }) } : {}) });
  if (paused) return "skipped: project is paused";
  if (unsettled) return unsettledLine(unsettled, owned, { now, ...stallLimits(env) });
  await closeFinishedRoles(runs, ownedList, runner);
  const result = await runner.startPattern({ project: cfg.project, name: pattern, task });
  if (result.status !== 201 || result.body?.status !== "running") throw Error(result.body?.detail || result.body?.error || `${pattern} run did not start`);
  return `started: run ${result.body.id}`;
}
