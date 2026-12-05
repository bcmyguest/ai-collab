// Removes OpenShell sandboxes that no live builder or project session owns: the leak a runner leaves when it stops
// before a sandbox's cleanup runs (docs/memory-exhaustion-2026-11-24.md). Only sandboxes carrying temmo's labels are
// considered; run, team and code sandboxes keep their own cleanup and are never removed here.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { builderExited } from "./builder/state.ts";
import { stateDir } from "./config.ts";
import { destroySandbox, KIND_LABEL, labelsOf, listAllSandboxes, MANAGED_LABEL, OWNER_LABEL, PROJECT_LABEL } from "./sandbox.ts";
import type { Env } from "./sandbox.ts";

/** Whether an owner of a sandbox still runs: a builder id, or a project with an unended session. */
export type SweepLive = { builder(id: string): boolean; project(project: string): boolean };
export type SweepResult = { destroyed: string[]; kept: string[]; failed: string[]; skipped: string };

const BUILDER_ID = /^[a-z0-9-]{1,63}$/;

/**
 * A builder is live while its state.json exists and has not exited. A builder directory with no state holds nothing;
 * a state that cannot be read, or an id that is not a builder id, is kept, since its owner cannot be told.
 */
export function liveBuilders(env: Env = process.env): (id: string) => boolean {
  return (id) => {
    if (!BUILDER_ID.test(id)) return true;
    const file = join(stateDir(env), "builders", id, "state.json");
    if (!existsSync(file)) return false;
    try { return !builderExited(JSON.parse(readFileSync(file, "utf8"))); } catch { return true; }
  };
}

function isLive(labels: Record<string, string>, live: SweepLive): boolean {
  const kind = labels[KIND_LABEL];
  if (kind === "builder") return live.builder(labels[OWNER_LABEL] ?? "");
  if (kind === "session") return live.project(labels[PROJECT_LABEL] ?? "");
  return true;
}

/**
 * Deletes each temmo-managed sandbox that no live owner claims. A failed list deletes nothing. Run twice in a row,
 * the second sweep finds nothing new: the removed sandboxes are gone from the list.
 */
export async function sweepOrphanSandboxes({ openshell, env, live, log = () => {} }: {
  openshell: string; env?: Env; live: SweepLive; log?: (line: string) => void;
}): Promise<SweepResult> {
  const result: SweepResult = { destroyed: [], kept: [], failed: [], skipped: "" };
  const list = await listAllSandboxes({ openshell, env });
  if (list.code !== 0) {
    result.skipped = list.stderr.trim() || `exit ${list.code}`;
    log(`sandbox sweep skipped: ${result.skipped}`);
    return result;
  }
  for (const sandbox of list.records) {
    const name = typeof sandbox?.name === "string" ? sandbox.name : "";
    const labels = labelsOf(sandbox) as Record<string, string>;
    if (!name || labels[MANAGED_LABEL] !== "true") continue;
    if (isLive(labels, live)) { result.kept.push(name); continue; }
    const out = await destroySandbox({ openshell, env, name });
    if (out.ok) {
      result.destroyed.push(name);
      log(`sandbox ${name} deleted: no live ${labels[KIND_LABEL]} owns it`);
    } else {
      result.failed.push(`${name}: ${out.detail}`);
      log(`sandbox ${name} sweep delete failed: ${out.detail}`);
    }
  }
  return result;
}
