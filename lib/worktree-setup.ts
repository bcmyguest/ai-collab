// Worktree setup in Cursor's .cursor/worktrees.json format (https://cursor.com/docs/configuration/worktrees): a fresh
// worktree has no dependencies, so an agent started in one otherwise spends its first turns rebuilding them.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const SETUP_FILE = join(".cursor", "worktrees.json");
// The runner's start answers within the UI's 70 s client timeout, and the harness open shares that budget.
export const WORKTREE_SETUP_TIMEOUT_MS = 45_000;
const TAIL_CHARS = 600;

export type WorktreeSetup = { ran: false } | { ran: true; ok: boolean; file: string; detail: string };

/** The setup a worktree gets: setup-worktree-unix over setup-worktree, from the worktree's file first, then the root's. */
export function setupSteps(worktree: string, root: string): { file: string; steps: string[][] } | null {
  for (const base of [worktree, root]) {
    const file = join(base, SETUP_FILE);
    if (!existsSync(file)) continue;
    let config: Record<string, unknown>;
    try { config = JSON.parse(readFileSync(file, "utf8")); } catch { return { file, steps: [] }; }
    const entry = config["setup-worktree-unix"] ?? config["setup-worktree"];
    // A string names a script relative to worktrees.json.
    if (typeof entry === "string" && entry) return { file, steps: [[resolve(dirname(file), entry)]] };
    if (Array.isArray(entry)) return { file, steps: entry.filter((c): c is string => typeof c === "string" && c.trim() !== "").map((c) => ["sh", "-c", c]) };
    return null;
  }
  return null;
}

/** Runs a fresh worktree's setup steps in order inside it, stopping at the first failure; never throws. */
export async function setupWorktree(worktree: string, root: string, { env = process.env, timeoutMs = WORKTREE_SETUP_TIMEOUT_MS }: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<WorktreeSetup> {
  const found = setupSteps(worktree, root);
  if (!found) return { ran: false };
  const { file, steps } = found;
  if (!steps.length) return { ran: true, ok: false, file, detail: `${SETUP_FILE} names no setup commands it can run` };
  const deadline = Date.now() + timeoutMs;
  for (const argv of steps) {
    const left = deadline - Date.now();
    const what = argv[0] === "sh" ? argv[2] : argv[0];
    if (left <= 0) return { ran: true, ok: false, file, detail: `timed out after ${timeoutMs} ms before: ${what}` };
    const out = await runStep(argv, { cwd: worktree, env: { ...env, ROOT_WORKTREE_PATH: root }, timeoutMs: left });
    if (out.code !== 0) {
      const why = out.timedOut ? `timed out after ${timeoutMs} ms` : `exited ${out.code ?? "on a signal"}`;
      return { ran: true, ok: false, file, detail: `${what} ${why}${out.tail ? `:\n${out.tail}` : ""}` };
    }
  }
  return { ran: true, ok: true, file, detail: `${steps.length} step(s) ran` };
}

/** The note a session's first prompt carries about its worktree's setup, or "" when the project has none. */
export function setupNote(setup: WorktreeSetup): string {
  if (!setup.ran) return "";
  return setup.ok
    ? `\n\n(ai-collab ran this worktree's setup from ${SETUP_FILE}: ${setup.detail}.)`
    : `\n\n(ai-collab could not finish this worktree's setup from ${SETUP_FILE}; dependencies may be missing until you run it: ${setup.detail})`;
}

// One step in its own process group, so a timeout also stops the tools it started.
function runStep(argv: string[], { cwd, env, timeoutMs }: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ code: number | null; timedOut: boolean; tail: string }> {
  return new Promise((done) => {
    let output = "";
    let timedOut = false;
    const keep = (chunk: Buffer) => { output = (output + chunk.toString("utf8")).slice(-TAIL_CHARS * 4); };
    const child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-(child.pid as number), "SIGKILL"); } catch { /* already gone */ }
    }, timeoutMs);
    const finish = (code: number | null, extra = "") => {
      clearTimeout(timer);
      done({ code, timedOut, tail: (output + extra).trim().slice(-TAIL_CHARS) });
    };
    child.on("error", (error) => finish(null, error.message));
    child.on("close", (code) => finish(code));
  });
}
