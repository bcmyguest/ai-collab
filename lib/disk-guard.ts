// Disk-full guard: checks free space on a schedule and before heavy runs. Below the threshold the scheduled check prunes
// docker's build cache and old unused images (in-use images stay); then, still low, it alerts once with ranked delete options.
import { execFile } from "node:child_process";
import { readdirSync, statfsSync, statSync } from "node:fs";
import path from "node:path";
import { autoDefaults, broadcastTopic, listProjects, loadConfig, stateDir } from "./config.ts";
import { alertPriority, readAlertLevel } from "./alerts.ts";
import { publish } from "./messaging.ts";
import { parseWorktreeList } from "./sessions/git-refs.ts";
import { readJson, withLock, writeJson } from "./store.ts";
import type { Cfg } from "./messaging.ts";

export const DEFAULT_MIN_FREE_GB = 50;
const GB = 1e9;
// A test dir touched within this window may belong to a running test run, so it is not offered.
const LIVE_TEST_DIR_MS = 3_600_000;
const TOOL_TIMEOUT_MS = 60_000;
// An image prune over tens of GB can take minutes.
const PRUNE_TIMEOUT_MS = 600_000;
/** What the scheduled guard runs when the disk is low: docker never removes an image a container uses. */
export const DOCKER_PRUNES: string[][] = [["builder", "prune", "-f"], ["image", "prune", "-af", "--filter", "until=24h"]];
const ALERT_PRIORITY = 4;
const USAGE = "usage: temmo disk [--before <label>] [--json]";

type Env = NodeJS.ProcessEnv;
/** One way to free space; the guard only names it, the operator runs the command. */
export type DiskOption = { kind: string; label: string; bytes: number; command: string };
export type DiskUse = { path: string; freeBytes: number; totalBytes: number };
type GuardState = { alertedAt: number; freeBytes: number; path: string };
/** What an automatic prune reclaimed: docker's own totals per command, and free space before and after. */
export type PruneReport = { reclaimedBytes: number; steps: Array<{ command: string; bytes: number; error?: string }>; freeBefore: number; freeAfter: number };
export type GuardResult =
  | { status: "off" | "ok"; use?: DiskUse; minFreeBytes?: number }
  | { status: "quiet"; use: DiskUse; minFreeBytes: number; alertedAt: number; pruned?: PruneReport }
  | { status: "pruned"; use: DiskUse; minFreeBytes: number; pruned: PruneReport; message: string; detail?: string }
  | { status: "alerted" | "unsent"; use: DiskUse; minFreeBytes: number; options: DiskOption[]; message: string; detail?: string; pruned?: PruneReport };
type Prune = (env: Env) => Promise<Omit<PruneReport, "freeBefore" | "freeAfter">>;
type Scan = (env: Env) => Promise<DiskOption[]>;
type Send = (cfg: Cfg, topic: string, message: string, opts: { title: string; priority?: number }) => Promise<string | true>;

/** The guard's settings from defaults.json: off without defaults.json (not an operator machine), else diskMinFreeGB (default 50) on diskGuardPath (default HOME). */
export function guardSettings(env: Env = process.env): { path: string; minFreeBytes: number } | null {
  const defaults = autoDefaults(env);
  if (!defaults) return null;
  const gb = Number(defaults.diskMinFreeGB ?? DEFAULT_MIN_FREE_GB);
  if (!Number.isFinite(gb) || gb <= 0) return null;
  const where = typeof defaults.diskGuardPath === "string" && path.isAbsolute(defaults.diskGuardPath) ? defaults.diskGuardPath : env.HOME || "/";
  return { path: where, minFreeBytes: gb * GB };
}

/** Free and total bytes of the filesystem holding target, as an unprivileged user sees them. */
export function diskUse(target: string): DiskUse {
  const s = statfsSync(target);
  return { path: target, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
}

/** "12.3 GB". */
export const gbText = (bytes: number): string => `${(bytes / GB).toFixed(1)} GB`;

function run(file: string, args: string[], env: Env): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: TOOL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(error ? "" : String(stdout)));
  });
}

/** Allocated bytes under target from du; 0 when du fails. */
export async function duBytes(target: string, env: Env = process.env): Promise<number> {
  const out = await run("du", ["-s", "--block-size=1", target], env);
  return Number(out.split(/\s/)[0]) || 0;
}

/** /tmp/aic-* dirs that npm test runs left behind; dirs touched in the last hour may be a live run and are skipped. */
export async function testDirOption(env: Env, now = Date.now()): Promise<DiskOption | null> {
  const tmp = env.TEMMO_DISK_TMP || "/tmp";
  let names: string[];
  try { names = readdirSync(tmp).filter((name) => name.startsWith("aic-")); } catch { return null; }
  const stale = names.map((name) => path.join(tmp, name)).filter((dir) => {
    const info = statSync(dir, { throwIfNoEntry: false });
    return info?.isDirectory() && now - info.mtimeMs > LIVE_TEST_DIR_MS;
  });
  if (!stale.length) return null;
  const bytes = (await Promise.all(stale.map((dir) => duBytes(dir, env)))).reduce((a, b) => a + b, 0);
  return { kind: "test-dirs", label: `${stale.length} leftover npm test dirs (${tmp}/aic-*)`, bytes, command: `rm -rf ${stale.join(" ")}` };
}

/** Git worktrees of every registered project; the main checkout is first in each list. */
async function worktrees(env: Env): Promise<Array<{ path: string; main: boolean }>> {
  const roots = [...new Set(listProjects(env).map((p: { root?: string }) => p.root).filter((r: unknown): r is string => typeof r === "string" && path.isAbsolute(r)))];
  const lists = await Promise.all(roots.map(async (root) => parseWorktreeList(await run("git", ["-C", root, "worktree", "list", "--porcelain"], env))
    .map((w, i) => ({ path: w.path, main: i === 0 }))));
  return lists.flat();
}

/** Per-worktree cargo target dirs (.temmo/memory/disk-full-cargo-worktrees.md): each worktree builds its own. */
export async function cargoOptions(env: Env, trees?: Array<{ path: string; main: boolean }>): Promise<DiskOption[]> {
  const list = trees ?? await worktrees(env);
  const found = list.filter((w) => statSync(path.join(w.path, "Cargo.toml"), { throwIfNoEntry: false }) && statSync(path.join(w.path, "target"), { throwIfNoEntry: false })?.isDirectory());
  return Promise.all(found.map(async (w) => ({
    kind: "cargo-target", label: `cargo target in ${w.path}${w.main ? " (main checkout)" : ""}`,
    bytes: await duBytes(path.join(w.path, "target"), env), command: `cargo clean --manifest-path ${path.join(w.path, "Cargo.toml")}`,
  })));
}

/** Bytes of a docker size like "12.3GB" or "512MB". */
export function parseDockerSize(text: string): number {
  const m = /^([\d.]+)\s*([kKMGT]?B)/.exec(text.trim());
  if (!m) return 0;
  const unit = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2]] ?? 0;
  return Number(m[1]) * unit;
}

/** Bytes from a prune's summary: "Total reclaimed space: 41GB" (image prune) or "Total:\t54.2GB" (builder prune). */
export function reclaimedBytes(text: string): number {
  const m = /Total(?: reclaimed space)?:\s*([\d.]+\s*[kKMGT]?B)/.exec(text);
  return m ? parseDockerSize(m[1].replace(/\s+/g, "")) : 0;
}

/** Runs each DOCKER_PRUNES command and totals what docker says it reclaimed; a failed command is reported, not thrown. */
export async function dockerPrune(env: Env): Promise<Omit<PruneReport, "freeBefore" | "freeAfter">> {
  const steps: PruneReport["steps"] = [];
  for (const args of DOCKER_PRUNES) {
    const command = `docker ${args.join(" ")}`;
    const out = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
      execFile("docker", args, { env, timeout: PRUNE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr || error?.message || "") }));
    });
    steps.push(out.ok ? { command, bytes: reclaimedBytes(out.stdout) } : { command, bytes: 0, error: out.stderr.trim().split("\n")[0] || "failed" });
  }
  return { reclaimedBytes: steps.reduce((sum, s) => sum + s.bytes, 0), steps };
}

/** The prune lines of a report: what each command reclaimed and the free space it left. */
export function pruneText(p: PruneReport): string {
  const steps = p.steps.map((s) => `  ${s.command}: ${s.error ? `failed: ${s.error}` : gbText(s.bytes)}`);
  return [`Pruned docker (in-use images kept): reclaimed ${gbText(p.reclaimedBytes)}, free ${gbText(p.freeBefore)} -> ${gbText(p.freeAfter)}.`, ...steps].join("\n");
}

/** Reclaimable sandbox images and build cache from docker system df. */
export async function dockerOptions(env: Env): Promise<DiskOption[]> {
  const out = await run("docker", ["system", "df", "--format", "{{json .}}"], env);
  const rows = out.split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line) as { Type?: string; Reclaimable?: string }; } catch { return {}; } });
  const bytes = (type: string): number => parseDockerSize(rows.find((r) => r.Type === type)?.Reclaimable ?? "");
  return [
    { kind: "docker-images", label: "unused sandbox images (docker)", bytes: bytes("Images"), command: "docker image prune -a" },
    { kind: "docker-cache", label: "docker build cache", bytes: bytes("Build Cache"), command: "docker builder prune" },
  ];
}

/** Settled builder copies and stale or merged worktrees, as a prune dry run counts them. */
async function pruneOption(env: Env): Promise<DiskOption | null> {
  const { pruneRepo, parseAge } = await import("./prune.ts");
  const roots = [...new Set(listProjects(env).map((p: { root?: string }) => p.root).filter((r: unknown): r is string => typeof r === "string"))];
  let bytes = 0;
  for (const root of roots) {
    try { bytes += (await pruneRepo({ env, root, olderThanMs: parseAge("7d") as number, apply: false })).reclaimedBytes; } catch { /* an unreadable repo offers nothing */ }
  }
  return { kind: "worktrees", label: "stale worktrees and settled builder copies", bytes, command: "temmo prune --apply" };
}

/** Every delete option found, largest first; options that free nothing are left out. */
export async function scanOptions(env: Env): Promise<DiskOption[]> {
  const found = await Promise.all([
    testDirOption(env).catch(() => null), pruneOption(env).catch(() => null),
    cargoOptions(env).catch(() => []), dockerOptions(env).catch(() => []),
  ]);
  return found.flat().filter((o): o is DiskOption => Boolean(o && o.bytes > 0)).sort((a, b) => b.bytes - a.bytes);
}

/** The alert text: free space, threshold, then each option with its size and the command that frees it. */
export function alertText(use: DiskUse, minFreeBytes: number, options: DiskOption[], before = "", pruned?: PruneReport): string {
  const head = [`Disk low: ${gbText(use.freeBytes)} free on ${use.path} (threshold ${gbText(minFreeBytes)})${before ? `, before ${before}` : ""}.`, ...(pruned ? [pruneText(pruned)] : [])].join("\n");
  const nothing = pruned ? "nothing else was deleted" : "nothing was deleted";
  if (!options.length) return `${head}\nNo delete option found; ${nothing}.`;
  const lines = options.map((o, i) => `${i + 1}. ${o.label}: ${gbText(o.bytes)}\n   ${o.command}`);
  return [head, `${nothing[0].toUpperCase()}${nothing.slice(1)}. Pick an option, largest first:`, ...lines].join("\n");
}

function stateFile(env: Env): string {
  return path.join(stateDir(env), "disk-guard.json");
}

// Already alerted in this low spell, unless free space has since halved.
function covered(prior: GuardState | undefined, use: DiskUse): boolean {
  return Boolean(prior && prior.path === use.path && use.freeBytes > prior.freeBytes / 2);
}

/**
 * Checks free space and alerts the operator once per low spell: a recovery above the threshold re-arms it, and free space halving
 * since the last alert sends one more. With prune (the scheduled check) a low disk first prunes docker and reports what that
 * reclaimed; it deletes nothing else. Returns what it decided.
 */
export async function guardDisk({ env = process.env, before = "", project = "", now = Date.now(), use: measure = diskUse, scan = scanOptions, send = publish, cfg, prune }: {
  env?: Env; before?: string; project?: string; now?: number; use?: (p: string) => DiskUse; scan?: Scan; send?: Send; cfg?: Cfg; prune?: Prune;
} = {}): Promise<GuardResult> {
  const settings = guardSettings(env);
  if (!settings) return { status: "off" };
  let use = measure(settings.path);
  const { minFreeBytes } = settings;
  const file = stateFile(env);
  const target = () => cfg ?? loadConfig(project ? { ...env, TEMMO_PROJECT: project } : env) as Cfg & { enabled?: boolean };
  const sendable = (to: Cfg) => (to as { enabled?: boolean }).enabled !== false && Boolean(to.project);
  const held = await withLock(file, async (): Promise<GuardResult> => {
    const prior = readJson<GuardState>(file);
    if (use.freeBytes >= minFreeBytes) {
      if (prior) writeJson(file, {});
      return { status: "ok", use, minFreeBytes };
    }
    let pruned: PruneReport | undefined;
    if (prune) {
      const freeBefore = use.freeBytes;
      const done = await prune(env);
      use = measure(settings.path);
      pruned = { ...done, freeBefore, freeAfter: use.freeBytes };
      if (use.freeBytes >= minFreeBytes) {
        if (prior) writeJson(file, {});
        const message = `Disk was low on ${use.path} (threshold ${gbText(minFreeBytes)}).\n${pruneText(pruned)}`;
        const to = target();
        if (!sendable(to)) return { status: "pruned", use, minFreeBytes, pruned, message, detail: "no project to report to" };
        try {
          await send(to, broadcastTopic(to.project), message, { title: `Disk pruned: ${gbText(pruned.reclaimedBytes)} reclaimed` });
        } catch (error) {
          return { status: "pruned", use, minFreeBytes, pruned, message, detail: (error as Error).message };
        }
        return { status: "pruned", use, minFreeBytes, pruned, message };
      }
    }
    if (prior?.alertedAt && covered(prior, use)) return { status: "quiet", use, minFreeBytes, alertedAt: prior.alertedAt, ...(pruned ? { pruned } : {}) };
    const options = await scan(env);
    const message = alertText(use, minFreeBytes, options, before, pruned);
    const to = target();
    const extra = pruned ? { pruned } : {};
    if (!sendable(to)) return { status: "unsent", use, minFreeBytes, options, message, detail: "no project to alert", ...extra };
    try {
      await send(to, broadcastTopic(to.project), message, { title: `Disk low: ${gbText(use.freeBytes)} free`, priority: alertPriority(readAlertLevel(env), "question", ALERT_PRIORITY) });
    } catch (error) {
      return { status: "unsent", use, minFreeBytes, options, message, detail: (error as Error).message, ...extra };
    }
    writeJson(file, { alertedAt: now, freeBytes: use.freeBytes, path: use.path });
    return { status: "alerted", use, minFreeBytes, options, message, ...extra };
  });
  return held.locked ? held.value : { status: "quiet", use, minFreeBytes, alertedAt: 0 };
}

/** Starts a check before a heavy run without waiting for it; a failure is only logged. */
export function guardBeforeRun(before: string, { env = process.env, project = "", log = (_line: string) => {} }: { env?: Env; project?: string; log?: (line: string) => void } = {}): Promise<void> {
  return guardDisk({ env, before, project }).then((r) => { if (r.status === "alerted" || r.status === "unsent") log(`disk guard: ${r.status} before ${before}`); }, (error: Error) => log(`disk guard: ${error.message}`));
}

/** `temmo disk [--before <label>] [--json]`: one check, as a schedules.json entry runs it; a low disk prunes docker first unless defaults.json sets diskAutoPrune false. */
export async function diskCli(argv: string[], { env, out, err, prune = dockerPrune }: { env: Env; out: { write: (t: string) => void }; err: { write: (t: string) => void }; prune?: Prune }): Promise<number> {
  const at = argv.indexOf("--before");
  const before = at >= 0 ? argv[at + 1] ?? "" : "";
  const known = argv.every((arg, i) => arg === "--json" || arg === "--before" || (i > 0 && argv[i - 1] === "--before"));
  if (!known || (at >= 0 && !before)) {
    err.write(`temmo: ${USAGE}\n`);
    return 2;
  }
  const result = await guardDisk({ env, before, prune: autoDefaults(env)?.diskAutoPrune === false ? undefined : prune });
  if (argv.includes("--json")) out.write(`${JSON.stringify(result, null, 2)}\n`);
  else if ("message" in result) out.write(`${result.message}\n`);
  const free = result.use ? `${gbText(result.use.freeBytes)} free` : "off: no defaults.json";
  err.write(`disk ${result.status}: ${free}\n`);
  return 0;
}
