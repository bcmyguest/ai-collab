/**
 * Harness² v2 CI watcher (docs/harness2-v2.md step 3, R2.4; docs/adr/0001).
 * Portable core: plain node ESM, no dependencies, needs only gh.
 * tick reads one PR's checks and the Actions runs of its head commit, reruns a flake once and
 * reports whether the author must act. A failure is a flake when a sibling run of the same workflow
 * on the same commit passed; the run's attempt number records that the one rerun already happened.
 */
import { spawnSync } from "node:child_process";

export const EXIT = { done: 0, error: 2, needsAgent: 10, waiting: 20 };
// Lines of `gh run view --log-failed` kept for the author; the end of a log holds the failure.
const EXCERPT_LINES = 80;

function defaultGh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 127, stdout: r.stdout || "", stderr: r.stderr || r.error?.message || "" };
}

/** runIdFromLink(link) -> the Actions run id in a check link, or null for a check outside Actions. */
export function runIdFromLink(link) {
  const m = String(link ?? "").match(/\/actions\/runs\/(\d+)/);
  return m ? m[1] : null;
}

/**
 * classify({checks, runs}) -> {state, pending, rerun, real, passed}
 * checks: `gh pr checks --json name,bucket,link` rows; runs: `gh run list --commit <head> --json
 * databaseId,workflowName,conclusion,attempt` rows. state is "waiting" while any check is pending or
 * none has reported, else "failed" when a real failure remains, "rerun" when only flakes failed,
 * "passed" otherwise. rerun lists the run ids to rerun; real lists {name, link, runId}.
 */
export function classify({ checks, runs }) {
  const pending = checks.filter((c) => c.bucket === "pending").map((c) => c.name);
  const empty = { pending, rerun: [], real: [], passed: [] };
  if (!checks.length || pending.length) return { state: "waiting", ...empty };
  const byId = new Map(runs.map((r) => [String(r.databaseId), r]));
  const rerun = new Set();
  const real = [];
  for (const c of checks) {
    if (c.bucket !== "fail" && c.bucket !== "cancel") continue;
    const runId = runIdFromLink(c.link);
    const run = runId ? byId.get(runId) : undefined;
    const sibling = run && runs.some((r) => String(r.databaseId) !== runId && r.workflowName === run.workflowName && r.conclusion === "success");
    if (c.bucket === "fail" && sibling && (run.attempt ?? 1) < 2) rerun.add(runId);
    else real.push({ name: c.name, link: c.link, runId });
  }
  const passed = checks.filter((c) => c.bucket === "pass").map((c) => c.name);
  const state = real.length ? "failed" : rerun.size ? "rerun" : "passed";
  return { state, pending, rerun: [...rerun], real, passed };
}

function parse(r, what) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`harness ci: gh ${what} failed: ${(r.stderr || r.stdout).trim()}`);
  }
}

function excerpt(text) {
  const lines = String(text).replace(/\n+$/, "").split("\n");
  return lines.slice(-EXCERPT_LINES).join("\n");
}

/**
 * tick({pr, gh}) -> {exitCode, state, sha, checks, rerun, real, error?}
 * One look at the PR: reruns flakes (`gh run rerun <id> --failed`) and fetches the failing log
 * excerpt of each real failure. exitCode: 0 all passed, 10 a real failure needs the author,
 * 20 still waiting (pending checks or a rerun started), 2 a gh error.
 */
export function tick({ pr, gh = defaultGh }) {
  try {
    const view = gh(["pr", "view", pr, "--json", "headRefOid"]);
    if (view.status !== 0) throw new Error(`harness ci: gh pr view ${pr} failed: ${(view.stderr || view.stdout).trim()}`);
    const sha = parse(view, "pr view").headRefOid;
    // gh pr checks exits 1 on a failed check and 8 on a pending one; the JSON is still on stdout.
    // With no checks reported yet it prints an error, which counts as waiting.
    const ch = gh(["pr", "checks", pr, "--json", "name,bucket,link,workflow"]);
    let checks;
    try {
      checks = JSON.parse(ch.stdout);
    } catch {
      if (/no checks reported/i.test(`${ch.stderr}${ch.stdout}`)) checks = [];
      else throw new Error(`harness ci: gh pr checks ${pr} failed: ${(ch.stderr || ch.stdout).trim()}`);
    }
    const rl = gh(["run", "list", "--commit", sha, "--json", "databaseId,workflowName,conclusion,attempt,event", "--limit", "100"]);
    if (rl.status !== 0) throw new Error(`harness ci: gh run list failed: ${(rl.stderr || rl.stdout).trim()}`);
    const runs = parse(rl, "run list");
    const result = { sha, checks, ...classify({ checks, runs }) };
    for (const id of result.rerun) {
      const r = gh(["run", "rerun", id, "--failed"]);
      if (r.status !== 0) throw new Error(`harness ci: gh run rerun ${id} failed: ${(r.stderr || r.stdout).trim()}`);
    }
    for (const f of result.real) {
      if (!f.runId) continue;
      const log = gh(["run", "view", f.runId, "--log-failed"]);
      f.excerpt = log.status === 0 ? excerpt(log.stdout) : `(no log: ${(log.stderr || log.stdout).trim()})`;
    }
    const exitCode = result.state === "failed" ? EXIT.needsAgent : result.state === "passed" ? EXIT.done : EXIT.waiting;
    return { exitCode, ...result };
  } catch (e) {
    return { exitCode: EXIT.error, state: "error", error: e.message };
  }
}

/** formatTick(result) -> the human report: one line per check, then each real failure's log excerpt. */
export function formatTick(r) {
  if (r.error) return r.error;
  const out = [];
  if (r.state === "waiting") out.push(r.pending.length ? `${r.pending.length} pending: ${r.pending.join(", ")}` : "waiting: no checks reported yet");
  else for (const c of r.checks) out.push(`${c.bucket.padEnd(8)} ${c.name}`);
  for (const id of r.rerun) out.push(`flake: a sibling run of the same commit passed; rerun the failed jobs of run ${id}`);
  for (const f of r.real) {
    out.push("", `real failure: ${f.name}${f.link ? ` (${f.link})` : ""}`);
    if (f.excerpt) out.push(f.excerpt);
  }
  return out.join("\n");
}
