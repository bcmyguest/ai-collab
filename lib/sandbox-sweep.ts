// Removes OpenShell sandboxes that no live builder or project session owns: the leak a runner leaves when it stops
// before a sandbox's cleanup runs (docs/memory-exhaustion-2026-11-24.md). Only sandboxes carrying temmo's labels are
// considered; run, team and code sandboxes keep their own cleanup and are never removed here.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { builderExited, builderSandbox } from "./builder/state.ts";
import { stateDir } from "./config.ts";
import { destroySandbox, KIND_LABEL, labelsOf, listAllSandboxes, MANAGED_LABEL, OWNER_LABEL, PROJECT_LABEL } from "./sandbox.ts";
import type { Env } from "./sandbox.ts";
import { labelValue } from "./wire-names.ts";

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

/** Whether any project session record is live: an unreadable record may be a live session, so it counts as live. */
export function sessionsLive(records: unknown[]): boolean {
  return records.some((record) => {
    const r = record as { live?: unknown; unreadable?: unknown };
    return r.unreadable === true || r.live === true;
  });
}

/** The builder ids that have a directory under the state dir. */
function builderIds(env: Env): string[] {
  try { return readdirSync(join(stateDir(env), "builders")); } catch { return []; }
}

function isLive(labels: Record<string, string>, live: SweepLive): boolean {
  const kind = labelValue(labels, "kind");
  if (kind === "builder") return live.builder(labelValue(labels, "owner") ?? "");
  if (kind === "session") return live.project(labelValue(labels, "project") ?? "");
  return true;
}

// A builder sandbox from before labels: b-<first 8 of the id>-<6 hex>. Its owner is the builder whose name it is.
const UNLABELLED_BUILDER = /^b-[A-Za-z0-9-]{0,8}-[0-9a-f]{6}$/;

function unlabelledLive(name: string, env: Env, live: SweepLive): boolean {
  const owners = builderIds(env).filter((id) => builderSandbox(id) === name);
  return owners.some((id) => live.builder(id));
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
    if (!name) continue;
    const unlabelled = Object.keys(labels).length === 0;
    if (unlabelled) {
      if (!UNLABELLED_BUILDER.test(name)) continue;
      if (unlabelledLive(name, env ?? {}, live)) { result.kept.push(name); continue; }
    } else {
      if (labelValue(labels, "managed") !== "true") continue;
      if (isLive(labels, live)) { result.kept.push(name); continue; }
    }
    const out = await destroySandbox({ openshell, env, name });
    if (out.ok) {
      result.destroyed.push(name);
      log(`sandbox ${name} deleted: no live ${unlabelled ? "builder" : labelValue(labels, "kind")} owns it`);
    } else {
      result.failed.push(`${name}: ${out.detail}`);
      log(`sandbox ${name} sweep delete failed: ${out.detail}`);
    }
  }
  return result;
}
