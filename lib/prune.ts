/** `temmo prune`: reclaim disk from settled builder copies and git worktrees; keeps every commit reachable. */
import { execFile } from "node:child_process";
import { parseArgs } from "node:util";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import { builderPaths, FINAL_PHASES, LIVE_STATES } from "./builder/state.ts";
import { unitState } from "./builder/supervisor.ts";
import { PROTECTED_CHECKOUTS } from "./builder-clean.ts";
import { stateDir } from "./config.ts";
import { ARCHIVE_NS, LEGACY_ARCHIVE_NS } from "./names.ts";
import { sessionRecords } from "./sessions/registry.ts";
import { commitIdentity } from "./sandbox.ts";
import { projectRoot } from "./sessions/launch.ts";
import { parseWorktreeList, type WorktreeRecord } from "./sessions/git-refs.ts";
import { openTasks, TaskNotFoundError } from "./tasks.ts";

export { parseWorktreeList };

export { ARCHIVE_NS };
export const LOG_CAP_BYTES = 1024 * 1024;
const MIN_CUTOFF_MS = 24 * 3_600_000;
const MIN_MERGED_CUTOFF_MS = 30 * 60_000;
const DEFAULT_MERGED_CUTOFF = "1h";
const SCAN_MAX_ENTRIES = 50_000;
const SCAN_SKIP = new Set([".git", "node_modules"]);
const ALLOWED_IGNORED = [/(^|\/)node_modules(\/|$)/, /(^|\/)\.next[^/]*(\/|$)/, /(^|\/)dist(\/|$)/, /^web\/next-env\.d\.ts$/];
const CARGO_TARGET = /^target(\/|$)/;
const LOCK_REASON = "temmo prune";
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime age unit
const AGE_UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const GIT_ENV_KEYS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"];
const GIT_TIMEOUT_MS = 120_000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const GH_TIMEOUT_MS = 60_000;
const GH_PR_LIMIT = "1000";
const USAGE = "usage: temmo prune [--apply] [--older-than 7d] [--merged-older-than 1h] [--repo <path>]... [--json]"
  + "   (cutoff at least 24h, merged cutoff at least 30m)";

// oxlint-disable-next-line typescript/no-explicit-any -- builder state.json is JSON read from disk
type Json = any;
type Env = NodeJS.ProcessEnv;
type GitError = Error & { stderr?: string };
export type PruneFlags = {
  apply: boolean; json: boolean; olderThan: string; olderThanMs: number; mergedOlderThan: string; mergedOlderThanMs: number; repos: string[];
};
export type BulkTarget = { kind: string; path: string; bytes?: number };
type BuilderArchive = { id: string; backRepo: string };
type RefArchive = { ref: string; sha: string };
/** keep, prune or remove, with the reason and any archive refs to write first; `reflog` holds HEAD reflog commits no ref reaches. */
export type Decision<A> = { action: "keep" | "prune" | "remove"; reason: string; archive: A | null; reflog?: RefArchive[] };
/** What gatherBuilder reads about one builder dir. */
export type BuilderFacts = {
  id: string; error: string; phase: string; commits: number; landed: boolean; root: string | null; mtimeMs: number; unitActive: string;
  pidAlive: boolean; taskOpen: boolean; bulk: Array<BulkTarget & { bytes: number }>; bytes: number; worktree: string; backExists: boolean;
  backRepo: string; backSha: string | null; archiveHead: string | null; archiveDiverged: boolean; backIgnoredBad?: string[];
};
/** What gatherWorktree reads about one git worktree. */
export type WorktreeFacts = {
  main: boolean; protected: boolean; locked: boolean; prunable: boolean; detached: boolean; head: string; path: string; error: string;
  dirty: number; ignoredBad: string[]; reflogOnly: string[]; inUse: boolean; builderOpen: boolean; nested: string; lastActivityMs: number;
  archiveRef: string; archiveSha: string | null; merged?: boolean;
};
type SessionSeen = { unreadable?: true; cwd?: string; live?: boolean; seenAt?: number };
/** Merged PR heads by branch name, from `gh pr list --state merged`. */
type MergedPrs = Map<string, Set<string>>;
type Ctx = {
  env: Env; root: string; liveCwds: () => string[]; sessions: () => SessionSeen[]; taskOpen: (state: Json) => boolean; builderWorktrees: Set<string>;
  mainSha: string | null; mergedPrs: MergedPrs | null;
};
type Category = { count: number; bytes: number };
/** The prune plan or result; the CLI prints it as JSON or text. */
export type PruneSummary = {
  mode: "apply" | "dry-run"; cutoff: string; mergedCutoff: string; mergedBase: Record<string, string | null>; reclaimedBytes: number;
  categories: Record<string, Category>;
  builders: Array<{ id: string; phase: string; bytes: number; targets: string[] }>;
  worktrees: Array<{ path: string; branch: string | null; detached: boolean; bytes: number; action: string }>;
  archives: Array<{ ref: string; sha: string | null; source: string }>;
  skipped: Array<{ kind: string; key: string; reason: string }>; skipReasons: Record<string, number>;
};
type Writer = { write: (text: string) => void };

/** Milliseconds for "7d", "24h", "30m" or "45s"; null for anything else. */
export function parseAge(text: string | undefined): number | null {
  const match = /^(\d+)([smhd])$/.exec(text ?? "");
  return match ? Number(match[1]) * AGE_UNITS[match[2]] : null;
}

/** Flags for prune, or null for an unknown flag, a bad age, a cutoff under 24h, or a merged cutoff under 30m. */
export function parsePruneArgs(argv: string[]): PruneFlags | null {
  let flags;
  try {
    ({ values: flags } = parseArgs({ args: argv, strict: true, options: {
      apply: { type: "boolean", default: false }, json: { type: "boolean", default: false }, "older-than": { type: "string", default: "7d" },
      "merged-older-than": { type: "string", default: DEFAULT_MERGED_CUTOFF }, repo: { type: "string", multiple: true, default: [] },
    } }));
  } catch { return null; }
  const { apply, json, "older-than": olderThan, "merged-older-than": mergedOlderThan, repo: repos } = flags;
  const olderThanMs = parseAge(olderThan);
  const mergedOlderThanMs = parseAge(mergedOlderThan);
  if (olderThanMs === null || olderThanMs < MIN_CUTOFF_MS) return null;
  if (mergedOlderThanMs === null || mergedOlderThanMs < MIN_MERGED_CUTOFF_MS) return null;
  return { apply, json, olderThan, olderThanMs, mergedOlderThan, mergedOlderThanMs, repos };
}

/** Bytes of disk the tree at `target` uses; an inode counts once. */
export function treeBytes(target: string, seen: Set<string> = new Set()): number {
  let info;
  try { info = lstatSync(target); } catch { return 0; }
  const key = `${info.dev}:${info.ino}`;
  if (seen.has(key)) return 0;
  seen.add(key);
  let total = info.blocks * 512;
  if (info.isDirectory() && !info.isSymbolicLink()) {
    for (const name of readdirSync(target)) total += treeBytes(path.join(target, name), seen);
  }
  return total;
}

/** Working directories of the processes in /proc; an unreadable cwd is not counted. */
export function readLiveCwds(proc = "/proc"): string[] {
  let pids: string[];
  try { pids = readdirSync(proc).filter((pid) => /^\d+$/.test(pid)); } catch { return []; }
  const cwds: string[] = [];
  for (const pid of pids) {
    try { cwds.push(readlinkSync(path.join(proc, pid, "cwd"))); } catch { /* exited, kernel thread, or not readable */ }
  }
  return cwds;
}

/** True when `wtPath` is the project checkout or a protected checkout, not a path inside one. */
export function isProtectedCheckout(wtPath: string, root: string): boolean {
  const real = (p: string) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
  const target = real(wtPath);
  return [root, ...PROTECTED_CHECKOUTS].some((base) => real(base) === target);
}

/** Bulky copies in one builder dir: clone, staged trees (with tools), sandbox downloads, and logs over the cap. */
export function builderBulkTargets(dir: string): BulkTarget[] {
  const targets: BulkTarget[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === "back") targets.push({ kind: "clone", path: full });
    else if (name === "stage") targets.push({ kind: "staged", path: full });
    else if (name.startsWith("download-")) targets.push({ kind: "downloads", path: full });
    else if (name.endsWith(".log")) {
      const info = lstatSync(full);
      if (info.isFile() && info.size > LOG_CAP_BYTES) targets.push({ kind: "logs", path: full });
    }
  }
  return targets;
}

/** Newest file mtime under `root`, skipping node_modules, .next and the `skip` paths; Infinity when the scan hits its entry cap. */
export function newestFileMs(root: string, maxEntries: number = SCAN_MAX_ENTRIES, skip: string[] = []): number {
  let newest = 0;
  let seen = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop() as string;
    let names: string[];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (SCAN_SKIP.has(name) || name.startsWith(".next")) continue;
      seen += 1;
      if (seen > maxEntries) return Infinity;
      const full = path.join(dir, name);
      if (skip.includes(full)) continue;
      let info;
      try { info = lstatSync(full); } catch { continue; }
      if (info.isDirectory()) stack.push(full);
      else newest = Math.max(newest, info.mtimeMs);
    }
  }
  return newest;
}

/** True when an ignored path is one a rebuild recreates: node_modules, .next* and dist anywhere, web/next-env.d.ts, and top-level target/ in a Cargo worktree. */
export function isAllowedIgnored(file: string, { cargo = false }: { cargo?: boolean } = {}): boolean {
  return ALLOWED_IGNORED.some((pattern) => pattern.test(file)) || (cargo && CARGO_TARGET.test(file));
}

/** Decide one worktree from its facts; a merged worktree waits only for `mergedCutoffMs`. Pure: no I/O. */
export function worktreeDecision(f: WorktreeFacts, cutoffMs: number, mergedCutoffMs: number = cutoffMs): Decision<RefArchive> {
  const keep = (reason: string): Decision<RefArchive> => ({ action: "keep", reason, archive: null });
  if (f.main) return keep("main worktree");
  if (f.protected) return keep("protected checkout");
  if (f.locked) return keep("locked");
  if (f.nested) return keep(`contains another worktree: ${f.nested}`);
  if (f.error) return keep(`unreadable: ${f.error}`);
  if (f.dirty > 0) return keep(`dirty: ${f.dirty} changed or untracked file(s)`);
  if (f.ignoredBad?.length) return keep(`ignored outside allowlist: ${f.ignoredBad[0]}`);
  if (f.inUse) return keep("in use: a live process has its cwd inside");
  if (f.builderOpen) return keep("builder task open");
  if (f.lastActivityMs >= (f.merged ? Math.max(cutoffMs, mergedCutoffMs) : cutoffMs)) return keep(f.merged ? "merged, newer than merged cutoff" : "newer than cutoff");
  if (f.detached && f.archiveSha && f.archiveSha !== f.head) return keep("archive ref points elsewhere");
  const archive = f.detached && !f.archiveSha ? { ref: f.archiveRef, sha: f.head } : null;
  const reason = f.detached ? "detached" : f.merged ? "merged" : "clean";
  const decision: Decision<RefArchive> = { action: f.prunable ? "prune" : "remove", reason: f.prunable ? "directory missing" : reason, archive };
  if (f.reflogOnly?.length) decision.reflog = f.reflogOnly.map((sha) => ({ ref: `${f.archiveRef}-reflog/${sha}`, sha }));
  return decision;
}

/** Decide one builder dir from its facts. Pure: no I/O. */
export function builderDecision(f: BuilderFacts, cutoffMs: number): Decision<BuilderArchive> {
  const keep = (reason: string): Decision<BuilderArchive> => ({ action: "keep", reason, archive: null });
  if (f.error) return keep(`unreadable: ${f.error}`);
  if (!FINAL_PHASES.includes(f.phase)) return keep(`unsettled: ${f.phase}`);
  if (LIVE_STATES.includes(f.unitActive) || f.unitActive === "unknown") return keep(`unit ${f.unitActive}`);
  if (f.pidAlive) return keep("process alive");
  if (f.taskOpen) return keep("task open");
  if (f.mtimeMs >= cutoffMs) return keep("newer than cutoff");
  let archive: BuilderArchive | null = null;
  if (f.backExists) {
    if (!f.root) return keep("unpreserved commits: no project root");
    if (f.archiveDiverged) return keep("archive ref differs from clone");
    if (f.backIgnoredBad?.length) return keep(`ignored outside node_modules: ${f.backIgnoredBad[0]}`);
    archive = { id: f.id, backRepo: f.backRepo };
  } else if (f.commits > 0 && !f.landed && !f.archiveHead) {
    return keep("unpreserved commits: no clone");
  }
  if (f.bytes === 0 && !archive) return keep("nothing to reclaim");
  return { action: "remove", reason: f.phase, archive };
}

function gitEnv(env: Env): Env {
  const next = { ...env };
  for (const key of GIT_ENV_KEYS) delete next[key];
  return next;
}

function runGit(cwd: string, args: string[], env: Env): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-C", cwd, ...args], { env: gitEnv(env), timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stderr }));
        return;
      }
      resolve(stdout);
    });
  });
}

/** An archive ref's sha under refs/temmo/archive, else under the old refs/ai-collab/archive; null when neither exists. */
async function archivedSha(root: string, rel: string, env: Env): Promise<string | null> {
  return (await revParse(root, `${ARCHIVE_NS}/${rel}`, env)) ?? (await revParse(root, `${LEGACY_ARCHIVE_NS}/${rel}`, env));
}

async function revParse(cwd: string, ref: string, env: Env): Promise<string | null> {
  try {
    return (await runGit(cwd, ["rev-parse", "--verify", "--quiet", ref], env)).trim() || null;
  } catch {
    return null;
  }
}

async function isAncestor(cwd: string, older: string, newer: string, env: Env): Promise<boolean> {
  try {
    await runGit(cwd, ["merge-base", "--is-ancestor", older, newer], env);
    return true;
  } catch {
    return false;
  }
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
  return true;
}

function oneLine(text: unknown): string {
  return String(text).replace(/\s+/g, " ").trim();
}

function builderIds(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((id) => {
    if (id === "." || id === ".." || id !== path.basename(id) || id.includes("\0")) return false;
    try { return lstatSync(path.join(root, id)).isDirectory(); } catch { return false; }
  });
}

/** True while a builder's task is open: unknown tasks are closed, an unreadable store is open. */
export function taskIsOpen(state: Json, env: Env): boolean {
  if (typeof state.task !== "string" || typeof state.project !== "string") return false;
  try {
    const task = openTasks(state.project, env).get(state.task);
    return task.status !== "done";
  } catch (error) {
    return !(error instanceof TaskNotFoundError);
  }
}

// Where node_modules sits at the worktree top: "link", "dir", "file" or "none".
function nodeModulesKind(wtPath: string): "link" | "dir" | "file" | "none" {
  try {
    const info = lstatSync(path.join(wtPath, "node_modules"));
    if (info.isSymbolicLink()) return "link";
    return info.isDirectory() ? "dir" : "file";
  } catch {
    return "none";
  }
}

/** Reads a builder's state and facts. Pure apart from the reads. */
async function gatherBuilder(id: string, ctx: Ctx): Promise<BuilderFacts> {
  const { env } = ctx;
  const paths = builderPaths(id, env);
  const f: BuilderFacts = { id, error: "", phase: "", commits: 0, landed: false, root: null, mtimeMs: 0, unitActive: "", pidAlive: false,
    taskOpen: false, bulk: [], bytes: 0, worktree: "", backExists: false, backRepo: "", backSha: null, archiveHead: null, archiveDiverged: false };
  let state: Json;
  try {
    state = JSON.parse(readFileSync(paths.state, "utf8"));
    f.mtimeMs = statSync(paths.state).mtimeMs;
  } catch {
    f.error = "state.json unreadable";
    return f;
  }
  f.phase = state.phase;
  f.commits = state.commits ?? 0;
  f.landed = Boolean(state.landed);
  f.root = typeof state.root === "string" ? state.root : null;
  f.worktree = typeof state.worktree === "string" ? state.worktree : "";
  f.unitActive = await unitState(paths.unit, env);
  f.pidAlive = Number.isSafeInteger(state.pid) && state.pid > 0 && isAlive(state.pid);
  f.taskOpen = ctx.taskOpen(state);
  f.bulk = builderBulkTargets(paths.dir).map((target) => ({ ...target, bytes: treeBytes(target.path) }));
  f.bytes = f.bulk.reduce((sum, target) => sum + target.bytes, 0);
  if (f.worktree) {
    f.backRepo = path.join(paths.dir, "back", path.basename(f.worktree));
    f.backExists = existsSync(path.join(f.backRepo, ".git"));
  }
  if (f.backExists) {
    try {
      const lines = (await runGit(f.backRepo, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignored=matching"], env))
        .split("\n").filter(Boolean);
      f.backIgnoredBad = lines.filter((line) => line.startsWith("!! ")).map((line) => line.slice(3))
        .filter((file) => !/^node_modules(\/|$)/.test(file));
    } catch (error) {
      f.error = oneLine((error as GitError).stderr || (error as Error).message);
    }
  }
  if (f.backExists && f.root) {
    f.backSha = await revParse(f.backRepo, "HEAD", env);
    f.archiveHead = await archivedSha(f.root, `${id}/HEAD`, env);
    f.archiveDiverged = Boolean(f.archiveHead && f.backSha && !(await isAncestor(f.root, f.archiveHead, f.backSha, env)));
  } else if (f.root) {
    f.archiveHead = await archivedSha(f.root, `${id}/HEAD`, env);
  }
  return f;
}

/** Tips of the worktree's HEAD reflog commits (other than HEAD) that no ref reaches; archiving the tips keeps every such commit. */
async function reflogOnlyCommits(root: string, admin: string | null, head: string, env: Env): Promise<string[]> {
  if (!admin) return [];
  const log = path.join(admin, "logs", "HEAD");
  if (!existsSync(log)) return [];
  const shas = new Set<string>();
  for (const line of readFileSync(log, "utf8").split("\n")) {
    const match = /^([0-9a-f]{40}) ([0-9a-f]{40}) /.exec(line);
    if (match) shas.add(match[2]);
  }
  shas.delete(head);
  shas.delete("0".repeat(40));
  if (!shas.size) return [];
  const unreachable = new Set((await runGit(root, ["rev-list", ...shas, "--not", "--all"], env)).split("\n").filter(Boolean));
  const entries = [...shas].filter((sha) => unreachable.has(sha));
  if (!entries.length) return [];
  return (await runGit(root, ["merge-base", "--independent", ...entries], env)).split("\n").filter(Boolean);
}

/** True when `head` is in `mainSha`: an ancestor, every commit patch-equivalent, or the tip of a merged PR for `branch`. */
async function isMerged(root: string, head: string, branch: string | null, ctx: Ctx): Promise<boolean> {
  if (!ctx.mainSha || !head) return false;
  if (await isAncestor(root, head, ctx.mainSha, ctx.env)) return true;
  let cherry: string[] = [];
  try { cherry = (await runGit(root, ["cherry", ctx.mainSha, head], ctx.env)).split("\n").filter(Boolean); } catch { /* fall through to the PR signal */ }
  if (cherry.length && cherry.every((line) => line.startsWith("- "))) return true;
  const name = branch?.replace(/^refs\/heads\//, "");
  return Boolean(name && ctx.mergedPrs?.get(name)?.has(head));
}

/** Fetches origin and returns the sha of its default branch; null when there is no origin or the fetch fails. */
export async function fetchMainSha(root: string, env: Env): Promise<string | null> {
  try {
    await runGit(root, ["remote", "get-url", "origin"], env);
    await runGit(root, ["fetch", "--quiet", "origin"], env);
  } catch {
    return null;
  }
  let ref = "refs/remotes/origin/main";
  try { ref = (await runGit(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], env)).trim() || ref; } catch { /* no origin/HEAD: use origin/main */ }
  return revParse(root, `${ref}^{commit}`, env);
}

/** Merged PR heads from `gh`; null when gh is missing, unauthenticated, or the repo is not on GitHub. */
export function mergedPrHeads(root: string, env: Env): Promise<MergedPrs | null> {
  const args = ["pr", "list", "--state", "merged", "--limit", GH_PR_LIMIT, "--json", "headRefName,headRefOid"];
  return new Promise((resolve) => {
    execFile("gh", args, { cwd: root, env: gitEnv(env), timeout: GH_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER }, (error, stdout) => {
      if (error) return resolve(null);
      try {
        const heads: MergedPrs = new Map();
        for (const pr of JSON.parse(stdout) as Array<{ headRefName: string; headRefOid: string }>) {
          heads.set(pr.headRefName, (heads.get(pr.headRefName) ?? new Set()).add(pr.headRefOid));
        }
        resolve(heads);
      } catch {
        resolve(null);
      }
    });
  });
}

async function adminDirOf(wt: WorktreeRecord, root: string, env: Env): Promise<string | null> {
  if (wt.prunable) {
    const common = (await runGit(root, ["rev-parse", "--git-common-dir"], env)).trim();
    return path.join(path.resolve(root, common), "worktrees", path.basename(wt.path));
  }
  try {
    return (await runGit(wt.path, ["rev-parse", "--absolute-git-dir"], env)).trim();
  } catch {
    return null;
  }
}

// The top-level target/ of a Cargo worktree, as a scan skip list.
function cargoTarget(wtPath: string): string[] {
  return existsSync(path.join(wtPath, "Cargo.toml")) ? [path.join(wtPath, "target")] : [];
}

// Newest of: HEAD commit, directory and file mtimes, index, HEAD reflog, and any session seen inside.
async function activityMs(wt: WorktreeRecord, admin: string | null, ctx: Ctx): Promise<number> {
  const times = [0];
  if (wt.head) {
    try { times.push(Number((await runGit(ctx.root, ["log", "-1", "--format=%ct", wt.head], ctx.env)).trim() || 0) * 1000); } catch { times.push(Infinity); }
  }
  if (existsSync(wt.path)) times.push(statSync(wt.path).mtimeMs, newestFileMs(wt.path, SCAN_MAX_ENTRIES, cargoTarget(wt.path)));
  if (admin && existsSync(path.join(admin, "index"))) times.push(statSync(path.join(admin, "index")).mtimeMs);
  if (admin && existsSync(path.join(admin, "logs", "HEAD"))) {
    for (const match of readFileSync(path.join(admin, "logs", "HEAD"), "utf8").matchAll(/ (\d{9,11}) [+-]\d{4}\t/g)) times.push(Number(match[1]) * 1000);
  }
  for (const session of ctx.sessions()) {
    if (session.unreadable) times.push(Infinity);
    const inside = session.cwd === wt.path || session.cwd?.startsWith(wt.path + path.sep);
    if (inside) times.push(session.live ? Infinity : session.seenAt ?? Infinity);
  }
  return Math.max(...times);
}

/** Reads one worktree's facts. Pure apart from the reads. */
async function gatherWorktree(wt: WorktreeRecord, index: number, worktrees: WorktreeRecord[], ctx: Ctx): Promise<WorktreeFacts> {
  const { env, root } = ctx;
  const f: WorktreeFacts = { main: index === 0, protected: isProtectedCheckout(wt.path, root), locked: wt.locked, prunable: wt.prunable,
    detached: wt.detached, head: wt.head, path: wt.path, error: "", dirty: 0, ignoredBad: [], reflogOnly: [], inUse: false,
    builderOpen: ctx.builderWorktrees.has(wt.path), nested: "", lastActivityMs: Infinity,
    archiveRef: `${ARCHIVE_NS}/wt-${path.basename(wt.path)}`, archiveSha: null };
  f.nested = worktrees.filter((other) => other.path !== wt.path && other.path.startsWith(wt.path + path.sep))
    .map((other) => path.basename(other.path))[0] ?? "";
  if (f.main) return f;
  const cwds = ctx.liveCwds();
  f.inUse = cwds.some((cwd) => cwd === wt.path || cwd.startsWith(wt.path + path.sep));
  const admin = await adminDirOf(wt, root, env);
  try {
    if (!wt.prunable) {
      const lines = (await runGit(wt.path, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignored=matching"], env))
        .split("\n").filter(Boolean);
      const ignored = lines.filter((line) => line.startsWith("!! ")).map((line) => line.slice(3));
      const tracked = lines.filter((line) => !line.startsWith("!! "));
      const linkOnly = nodeModulesKind(wt.path) === "link" && tracked.filter((line) => line === "?? node_modules").length === 1;
      f.dirty = tracked.length - (linkOnly ? 1 : 0);
      const cargo = existsSync(path.join(wt.path, "Cargo.toml"));
      f.ignoredBad = ignored.filter((file) => !isAllowedIgnored(file, { cargo }));
    }
    f.reflogOnly = await reflogOnlyCommits(root, admin, wt.head, env);
    f.lastActivityMs = await activityMs(wt, admin, ctx);
    f.merged = await isMerged(root, wt.head, wt.branch, ctx);
  } catch (error) {
    f.error = oneLine((error as GitError).stderr || (error as Error).message);
  }
  if (wt.detached) f.archiveSha = await archivedSha(root, `wt-${path.basename(wt.path)}`, env);
  return f;
}

// Archives a builder's clone: commits uncommitted work, then copies every branch and HEAD into the project repo.
async function archiveBuilder(archive: BuilderArchive, ctx: Ctx): Promise<RefArchive> {
  const ref = `${ARCHIVE_NS}/${archive.id}`;
  if ((await runGit(archive.backRepo, ["status", "--porcelain"], ctx.env)).trim()) {
    await runGit(archive.backRepo, ["add", "-A", "--", ".", ":!node_modules"], ctx.env);
    const identity = await commitIdentity({ git: (repo, args) => runGit(repo, args, ctx.env), repo: archive.backRepo });
    await runGit(archive.backRepo, [...identity, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "prune: archive uncommitted work"], ctx.env);
  }
  const sha = (await runGit(archive.backRepo, ["rev-parse", "HEAD"], ctx.env)).trim();
  const refspecs = [`refs/heads/*:${ref}/heads/*`, `refs/tags/*:${ref}/tags/*`, `HEAD:${ref}/HEAD`];
  if (await revParse(archive.backRepo, "refs/stash", ctx.env)) refspecs.push(`refs/stash:${ref}/stash`);
  await runGit(ctx.root, ["fetch", "--quiet", "--no-tags", archive.backRepo, ...refspecs], ctx.env);
  if (await revParse(ctx.root, `${ref}/HEAD`, ctx.env) !== sha) throw new Error(`could not verify ${ref}/HEAD`);
  return { ref: `${ref}/HEAD`, sha };
}

async function setRef(root: string, ref: string, sha: string, env: Env): Promise<void> {
  await runGit(root, ["update-ref", ref, sha], env);
  if (await revParse(root, ref, env) !== sha) throw new Error(`could not verify ${ref}`);
}

function removeTargets(dir: string, targets: BulkTarget[]): void {
  for (const target of targets) {
    if (path.dirname(target.path) !== dir) throw new Error(`refusing to remove ${target.path}`);
    rmSync(target.path, { recursive: true, force: true });
  }
}

// Removes the worktree. A refused removal unlinks only its node_modules symlink, then retries; a failed retry restores the link.
async function removeWorktree(root: string, wtPath: string, env: Env): Promise<void> {
  try {
    await runGit(root, ["worktree", "remove", wtPath], env);
  } catch (error) {
    const link = path.join(wtPath, "node_modules");
    if (nodeModulesKind(wtPath) !== "link") throw error;
    const target = readlinkSync(link);
    unlinkSync(link);
    try {
      await runGit(root, ["worktree", "remove", wtPath], env);
    } catch (retryError) {
      symlinkSync(target, link);
      throw retryError;
    }
  }
}

function addCategory(categories: Record<string, Category>, kind: string, bytes: number): void {
  const entry = categories[kind] ?? { count: 0, bytes: 0 };
  categories[kind] = { count: entry.count + 1, bytes: entry.bytes + bytes };
}

/** Plan (and with `apply`, carry out) the prune for one repo and, unless `builders` is false, its builder state. */
export async function pruneRepo({ env, root, olderThanMs, mergedOlderThanMs = parseAge(DEFAULT_MERGED_CUTOFF) as number, apply, now = Date.now(),
  cwds = readLiveCwds, sessions = () => [], taskOpen = (state) => taskIsOpen(state, env), builders: withBuilders = true }: {
  env: Env; root: string; olderThanMs: number; mergedOlderThanMs?: number; apply: boolean; now?: number; cwds?: (() => string[]) | string[];
  sessions?: () => SessionSeen[]; taskOpen?: (state: Json) => boolean; builders?: boolean;
}): Promise<PruneSummary> {
  if (olderThanMs < MIN_CUTOFF_MS) throw new Error("cutoff must be at least 24h");
  if (mergedOlderThanMs < MIN_MERGED_CUTOFF_MS) throw new Error("merged cutoff must be at least 30m");
  const cutoffMs = now - olderThanMs;
  const mergedCutoffMs = now - mergedOlderThanMs;
  const liveCwds = () => (typeof cwds === "function" ? cwds() : cwds);
  const ctx: Ctx = { env, root, liveCwds, sessions, taskOpen, builderWorktrees: new Set(), mainSha: null, mergedPrs: null };
  const summary: PruneSummary = { mode: apply ? "apply" : "dry-run", cutoff: new Date(cutoffMs).toISOString(),
    mergedCutoff: new Date(mergedCutoffMs).toISOString(), mergedBase: {}, reclaimedBytes: 0,
    categories: {}, builders: [], worktrees: [], archives: [], skipped: [], skipReasons: {} };
  const skip = (kind: string, key: string, reason: string) => summary.skipped.push({ kind, key, reason });

  const buildersRoot = path.join(stateDir(env), "builders");
  const builders: BuilderFacts[] = [];
  for (const id of withBuilders ? builderIds(buildersRoot) : []) builders.push(await gatherBuilder(id, ctx));
  ctx.builderWorktrees = new Set(builders.filter((f) => f.taskOpen && f.worktree).map((f) => f.worktree));
  for (const f of builders) {
    const decision = builderDecision(f, cutoffMs);
    if (decision.action === "keep") {
      skip("builder", f.id, decision.reason);
      continue;
    }
    let current = f;
    let archived: { ref: string; sha: string | null } | null = null;
    try {
      if (apply) {
        current = await gatherBuilder(f.id, ctx);
        const again = builderDecision(current, cutoffMs);
        if (again.action !== "remove") {
          skip("builder", f.id, again.reason);
          continue;
        }
        if (again.archive) archived = await archiveBuilder(again.archive, ctx);
        removeTargets(builderPaths(f.id, env).dir, current.bulk);
      } else if (decision.archive) {
        archived = { ref: `${ARCHIVE_NS}/${f.id}/HEAD`, sha: f.backSha };
      }
    } catch (error) {
      skip("builder", f.id, `remove failed: ${oneLine((error as Error).message)}`);
      continue;
    }
    if (archived) summary.archives.push({ ref: archived.ref, sha: archived.sha, source: f.id });
    for (const target of current.bulk) addCategory(summary.categories, target.kind, target.bytes);
    summary.builders.push({ id: f.id, phase: f.phase, bytes: f.bytes, targets: f.bulk.map((t) => t.kind) });
    summary.reclaimedBytes += f.bytes;
  }

  ctx.mainSha = await fetchMainSha(root, env);
  if (ctx.mainSha) ctx.mergedPrs = await mergedPrHeads(root, env);
  summary.mergedBase[root] = ctx.mainSha;
  const worktrees = parseWorktreeList(await runGit(root, ["worktree", "list", "--porcelain"], env));
  const keptPrunable: string[] = [];
  for (const [index, wt] of worktrees.entries()) {
    const f = await gatherWorktree(wt, index, worktrees, ctx);
    const decision = worktreeDecision(f, cutoffMs, mergedCutoffMs);
    if (decision.action === "keep") {
      skip("worktree", wt.path, decision.reason);
      if (wt.prunable && !wt.locked) keptPrunable.push(wt.path);
      continue;
    }
    const bytes = existsSync(wt.path) ? treeBytes(wt.path) : 0;
    let final = decision;
    try {
      if (apply && decision.action === "remove") {
        const verdict = await lockedRecheck(wt, index, worktrees, ctx, cutoffMs, mergedCutoffMs);
        if (verdict.action !== "remove") {
          skip("worktree", wt.path, verdict.reason);
          continue;
        }
        final = verdict;
        await removeWorktree(root, wt.path, env);
      } else if (apply) {
        for (const ref of archivesOf(decision)) await setRef(root, ref.ref, ref.sha, env);
      }
    } catch (error) {
      skip("worktree", wt.path, `remove failed: ${oneLine((error as GitError).stderr || (error as Error).message)}`);
      continue;
    }
    for (const ref of archivesOf(final)) summary.archives.push({ ref: ref.ref, sha: ref.sha, source: wt.path });
    if (decision.action === "remove") addCategory(summary.categories, "worktrees", bytes);
    summary.worktrees.push({ path: wt.path, branch: wt.branch, detached: wt.detached, bytes: decision.action === "remove" ? bytes : 0, action: decision.action });
    summary.reclaimedBytes += decision.action === "remove" ? bytes : 0;
  }
  if (apply) await pruneEntries(root, keptPrunable, env);
  for (const item of summary.skipped) {
    const key = item.reason.split(":")[0];
    summary.skipReasons[key] = (summary.skipReasons[key] ?? 0) + 1;
  }
  return summary;
}

// The detached HEAD archive and the reflog archives a decision writes before removal.
function archivesOf(decision: Decision<RefArchive>): RefArchive[] {
  return [...(decision.archive ? [decision.archive] : []), ...(decision.reflog ?? [])];
}

// Re-reads every rule under a lock and writes the archives; the lock is released on every path, including a failed archive.
async function lockedRecheck(wt: WorktreeRecord, index: number, worktrees: WorktreeRecord[], ctx: Ctx, cutoffMs: number,
  mergedCutoffMs: number): Promise<Decision<RefArchive>> {
  const { env, root } = ctx;
  await runGit(root, ["worktree", "lock", "--reason", LOCK_REASON, wt.path], env);
  let verdict: Decision<RefArchive>;
  try {
    verdict = worktreeDecision(await gatherWorktree(wt, index, worktrees, ctx), cutoffMs, mergedCutoffMs);
    if (verdict.action === "remove") for (const ref of archivesOf(verdict)) await setRef(root, ref.ref, ref.sha, env);
  } finally {
    await runGit(root, ["worktree", "unlock", wt.path], env);
  }
  return verdict;
}

// Removes the admin entries of missing worktrees that were chosen; locks the kept ones so git leaves them.
async function pruneEntries(root: string, keptPrunable: string[], env: Env): Promise<void> {
  for (const kept of keptPrunable) await runGit(root, ["worktree", "lock", "--reason", LOCK_REASON, kept], env);
  await runGit(root, ["worktree", "prune"], env);
  for (const kept of keptPrunable) await runGit(root, ["worktree", "unlock", kept], env);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(2)} MB`;
  return `${bytes} B`;
}

/** One line for logs and schedule records: mode, bytes, counts, and the three most common skip reasons. */
export function summaryLine(summary: PruneSummary): string {
  const mode = summary.mode === "apply" ? "applied" : "dry run";
  const verb = summary.mode === "apply" ? "reclaimed" : "reclaimable";
  const categories = Object.entries(summary.categories).map(([kind, entry]) => `${kind} ${entry.count}`).join(", ");
  const top = Object.entries(summary.skipReasons).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, count]) => `${reason} ${count}`).join(", ");
  const removed = summary.worktrees.filter((w) => w.action === "remove").length;
  return `prune ${mode}: ${verb} ${formatBytes(summary.reclaimedBytes)}; builders ${summary.builders.length}`
    + `${categories ? ` (${categories})` : ""}; worktrees ${removed}; archives ${summary.archives.length}`
    + `; skipped ${summary.skipped.length}${top ? ` (${top})` : ""}`;
}

/** Human-readable report for `prune`. */
export function renderPrune(summary: PruneSummary): string {
  const lines = [
    summary.mode === "apply" ? "prune: applied" : "prune: dry run, nothing deleted (pass --apply to delete)",
    `cutoff ${summary.cutoff}`,
    `builders: ${summary.builders.length} to prune`,
  ];
  for (const [kind, entry] of Object.entries(summary.categories)) lines.push(`  ${kind}: ${entry.count} (${formatBytes(entry.bytes)})`);
  lines.push(`worktrees: ${summary.worktrees.filter((w) => w.action === "remove").length} to remove`);
  lines.push(`archive refs: ${summary.archives.length}`);
  lines.push(`reclaimable: ${formatBytes(summary.reclaimedBytes)}`);
  lines.push(`skipped: ${summary.skipped.length}`);
  for (const [reason, count] of Object.entries(summary.skipReasons)) lines.push(`  ${reason}: ${count}`);
  for (const item of summary.skipped) lines.push(`  ${item.kind} ${item.key}: ${item.reason}`);
  return `${lines.join("\n")}\n`;
}

/** Adds `next` into `into`: totals, categories, skip reasons and lists. */
export function mergeSummaries(into: PruneSummary, next: PruneSummary): PruneSummary {
  into.reclaimedBytes += next.reclaimedBytes;
  for (const [kind, entry] of Object.entries(next.categories)) {
    const have = into.categories[kind] ?? { count: 0, bytes: 0 };
    into.categories[kind] = { count: have.count + entry.count, bytes: have.bytes + entry.bytes };
  }
  for (const [reason, count] of Object.entries(next.skipReasons)) into.skipReasons[reason] = (into.skipReasons[reason] ?? 0) + count;
  Object.assign(into.mergedBase, next.mergedBase);
  into.builders.push(...next.builders);
  into.worktrees.push(...next.worktrees);
  into.archives.push(...next.archives);
  into.skipped.push(...next.skipped);
  return into;
}

/** `temmo prune [--apply] [--older-than 7d] [--merged-older-than 1h] [--repo <path>]... [--json]`. */
export async function prune(argv: string[], { env, cfg, out, err }: { env: Env; cfg: { project: string; stateDir: string }; out: Writer; err: Writer }): Promise<number> {
  const flags = parsePruneArgs(argv);
  if (!flags) {
    err.write(`temmo: ${USAGE}\n`);
    return 2;
  }
  try {
    const root = projectRoot(cfg.project, env);
    const base = { env, olderThanMs: flags.olderThanMs, mergedOlderThanMs: flags.mergedOlderThanMs, apply: flags.apply, sessions: () => sessionRecords(cfg) };
    const summary = await pruneRepo({ ...base, root });
    for (const repo of new Set(flags.repos.map((p) => path.resolve(p)))) {
      if (isProtectedCheckout(repo, root)) continue;
      try {
        mergeSummaries(summary, await pruneRepo({ ...base, root: repo, builders: false }));
      } catch (error) {
        summary.skipped.push({ kind: "repo", key: repo, reason: `unreadable: ${oneLine((error as GitError).stderr || (error as Error).message)}` });
        summary.skipReasons.unreadable = (summary.skipReasons.unreadable ?? 0) + 1;
      }
    }
    out.write(flags.json ? `${JSON.stringify(summary, null, 2)}\n` : renderPrune(summary));
    err.write(`${summaryLine(summary)}\n`);
    return 0;
  } catch (error) {
    err.write(`temmo: prune: ${(error as Error).message}\n`);
    return 1;
  }
}
