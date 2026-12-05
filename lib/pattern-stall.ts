// Finds pattern runs that stopped moving: a live role whose session is gone, or idle with no handoff for too long.
// The runner fails a role over or settles the run from this; a scheduled tick names the stuck run instead of skipping silently.
import { autoDefaults } from "./config.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- run files and owned records are JSON read from disk
type Json = any;

export const OFFLINE_MINUTES = 10;
export const IDLE_HOURS = 6;

export type Stale = { role: string; index: number; address: string; state: "dead" | "idle" | "stuck"; since: number; action: "failover" | "fail" | "wait" };
export type StallLimits = { offlineMs: number; idleMs: number };

/** defaults.json `patternOfflineMinutes` and `patternIdleHours`, else 10 minutes and 6 hours. */
export function stallLimits(env: NodeJS.ProcessEnv = process.env): StallLimits {
  const defaults = autoDefaults(env) ?? {};
  const positive = (value: unknown, fallback: number) => (typeof value === "number" && value > 0 ? value : fallback);
  return {
    offlineMs: positive(defaults.patternOfflineMinutes, OFFLINE_MINUTES) * 60_000,
    idleMs: positive(defaults.patternIdleHours, IDLE_HOURS) * 3_600_000,
  };
}

const addressOf = (run: Json, role: string, index: number): string => run.instances?.[role]?.[index] || (index === 0 ? run.sessions?.[role] ?? "" : "");

/** When this instance last received work: its latest incoming handoff or failover, else the run start. */
export function enteredAt(run: Json, role: string, index: number): number {
  const into = (run.handoffs ?? []).filter((item: Json) => item.to === role && String(item.instance ?? "").split(",").includes(String(index)));
  return Math.max(run.startedAt ?? 0, ...into.map((item: Json) => item.at ?? 0), ...(run.failovers ?? []).filter((item: Json) => item.role === role && item.index === index).map((item: Json) => item.at ?? 0));
}

/**
 * The live instances of a running run that stopped. A session whose owned record is missing or ended is dead: it fails over
 * after offlineMs. An idle session (no turn running) with no handoff or turn since is idle: past idleMs the run is settled.
 * A session in a turn with no harness event for idleMs is stuck (a hung harness, or a turn whose run events were dropped)
 * and settles the run the same way. A dead session past idleMs settles the run too, so an old run never launches fresh
 * agents. `owned` maps address to owned record; `activity` gives the runner's last harness event for an address.
 * The clock reads the record's lastTurnAt, not updatedAt: a runner restart or resume rewrites the record without progress.
 */
export function staleRoles(run: Json, owned: Map<string, Json>, { now, offlineMs, idleMs, activity }: { now: number; activity?: (address: string) => number | undefined } & StallLimits): Stale[] {
  if (run?.status !== "running") return [];
  const out: Stale[] = [];
  for (const { role, index } of run.live ?? []) {
    const address = addressOf(run, role, index);
    // A call role waits on its child run, whose own roles the reaper checks.
    if (!address || address.startsWith("run:")) continue;
    const record = owned.get(address);
    const entered = enteredAt(run, role, index);
    if (!record || record.status === "ended") {
      const since = Math.max(entered, record?.updatedAt ?? 0);
      const age = now - since;
      out.push({ role, index, address, state: "dead", since, action: age >= idleMs ? "fail" : age >= offlineMs ? "failover" : "wait" });
      continue;
    }
    const lastTurn = record.lastTurnAt ?? record.updatedAt ?? 0;
    if (record.status === "running") {
      const since = Math.max(entered, activity?.(address) ?? lastTurn);
      if (now - since >= idleMs) out.push({ role, index, address, state: "stuck", since, action: "fail" });
      continue;
    }
    if (record.status !== "idle" || record.run) continue;
    const since = Math.max(entered, lastTurn);
    out.push({ role, index, address, state: "idle", since, action: now - since >= idleMs ? "fail" : "wait" });
  }
  return out;
}

/** The line a scheduled tick logs when an earlier run of its pattern is unsettled: stuck (with its role and date) or still active. */
export function unsettledLine(run: Json, owned: Map<string, Json>, limits: { now: number } & StallLimits): string {
  const stuck = staleRoles(run, owned, limits).filter((item) => item.action !== "wait");
  if (stuck.length) {
    const first = stuck.sort((a, b) => a.since - b.since)[0];
    return `skipped: run ${run.id} stuck since ${new Date(first.since).toISOString()} (role ${first.role} ${first.state}: ${first.address})`;
  }
  return `skipped: run ${run.id} ${run.status} since ${new Date(run.startedAt ?? limits.now).toISOString()}`;
}
