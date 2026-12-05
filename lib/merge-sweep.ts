// The factory's merge sweep, run on the host with gh. Agents never merge. The policy file comes from the base branch, so
// a PR cannot loosen its own gate; shadow mode writes nothing and logs what it would do. docs/teams.md#merge-policy
import { posix } from "node:path";
import { checkState, execRun, type LandRun } from "./land.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- gh JSON and task records
type Json = any;
type Tasks = { list(): Json[]; update(id: string, patch: Json): Promise<Json> };

const SHA = /^[0-9a-f]{40}$/;
export const POLICY_PATH = ".temmo/factory/merge-policy.json";
// Where main kept the policy before the rename; read when main has no .temmo copy yet.
export const LEGACY_POLICY_PATH = ".ai-collab/factory/merge-policy.json";
export const MODES = ["disabled", "shadow", "live"] as const;
export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export const MERGE_OPTION = "Merge";
export const HOLD_OPTION = "Hold";
const FINDING = /^finding (low|medium|high|critical) ([\w.-]+):/;
const RESOLVED = /^resolved ([\w.-]+)\b/;

type Rule = { glob: string; reason: string };
export type Policy = { mode: (typeof MODES)[number]; blockSeverity: (typeof SEVERITIES)[number]; maxFiles: number; maxLines: number; only: string[]; never: Rule[] };
/** One changed file as the PR files API reports it; a rename carries its old path too. */
export type Change = { filename: string; previous_filename?: string; status: string; additions: number; deletions: number };
export type SweepAction = { pr: number; task?: string; action: "merged" | "would merge" | "asked" | "would ask" | "held" | "blocked" | "waiting" | "withdrawn" | "would withdraw" | "skipped"; detail: string };

/** Parses the policy text; throws on anything malformed, so a bad policy merges nothing. */
export function parsePolicy(text: string): Policy {
  const raw = JSON.parse(text);
  if (!MODES.includes(raw?.mode)) throw new Error(`merge policy mode must be one of ${MODES.join(", ")}`);
  if (!SEVERITIES.includes(raw.blockSeverity)) throw new Error(`merge policy blockSeverity must be one of ${SEVERITIES.join(", ")}`);
  for (const key of ["maxFiles", "maxLines"]) if (!Number.isInteger(raw[key]) || raw[key] < 1) throw new Error(`merge policy ${key} must be a positive integer`);
  if (!Array.isArray(raw.only) || !Array.isArray(raw.never) || !raw.never.length) throw new Error("merge policy needs an only list and a non-empty never list");
  return { mode: raw.mode, blockSeverity: raw.blockSeverity, maxFiles: raw.maxFiles, maxLines: raw.maxLines, only: raw.only.map(String), never: raw.never.map((rule: Json) => ({ glob: String(rule.glob), reason: String(rule.reason) })) };
}

/** Why the operator must tap before a merge: never paths, existing tests, paths off the only list, the blast radius. Renames count both paths. */
export function needsOperator(policy: Policy, changes: Change[]): string[] {
  const reasons = new Set<string>();
  for (const change of changes) {
    const paths = [change.filename, ...(change.previous_filename ? [change.previous_filename] : [])];
    for (const path of paths) {
      for (const rule of policy.never) if (posix.matchesGlob(path, rule.glob)) reasons.add(rule.reason);
      if (policy.only.length && !policy.only.some((glob) => posix.matchesGlob(path, glob))) reasons.add("paths outside the only list");
      // The old path of a rename existed on main; a new path exists there only when modified or removed.
      const existed = path === change.previous_filename || ["modified", "removed", "changed"].includes(change.status);
      if (path.startsWith("test/") && existed) reasons.add("existing tests");
    }
  }
  if (changes.length > policy.maxFiles) reasons.add(`${changes.length} files (cap ${policy.maxFiles})`);
  const lines = changes.reduce((sum, change) => sum + (change.additions ?? 0) + (change.deletions ?? 0), 0);
  if (lines > policy.maxLines) reasons.add(`${lines} lines (cap ${policy.maxLines})`);
  return [...reasons];
}

/** Open review findings at or above the policy's severity. Only the finding's author clears it with "resolved <id>". */
export function openFindings(task: Json, blockSeverity: Policy["blockSeverity"]): string[] {
  const open = new Map<string, { severity: string; by: string }>();
  for (const entry of task?.progress ?? []) {
    const text = String(entry.text ?? "");
    const found = FINDING.exec(text);
    if (found) { open.set(found[2], { severity: found[1], by: String(entry.by ?? "") }); continue; }
    const resolved = RESOLVED.exec(text);
    if (resolved && open.get(resolved[1])?.by === String(entry.by ?? "")) open.delete(resolved[1]);
  }
  const floor = SEVERITIES.indexOf(blockSeverity);
  return [...open].filter(([, item]) => SEVERITIES.indexOf(item.severity as Policy["blockSeverity"]) >= floor).map(([id, item]) => `${item.severity} ${id}`);
}

/** The task whose progress approves this head: "approved <sha>" from the feature run's reviewer. */
export function approvedTask(tasks: Json[], headSha: string): Json | undefined {
  return tasks.find((task) => (task.progress ?? []).some((entry: Json) => String(entry.text ?? "").split(/\s+/).join(" ").includes(`approved ${headSha}`)));
}

async function gh(run: LandRun, cwd: string, argv: string[]): Promise<string> {
  const result = await run("gh", argv, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`gh ${argv.slice(0, 2).join(" ")} failed: ${String(result.stderr ?? "").trim().split("\n").at(-1) || `exit ${result.status}`}`);
  return String(result.stdout).trim();
}

/** The base branch's policy, from .temmo or else the old .ai-collab path. Throws when it is missing or malformed. */
export async function basePolicy(run: LandRun, cwd: string): Promise<Policy> {
  await run("git", ["fetch", "--quiet", "origin", "main"], { cwd, encoding: "utf8" });
  for (const file of [POLICY_PATH, LEGACY_POLICY_PATH]) {
    const shown = await run("git", ["show", `origin/main:${file}`], { cwd, encoding: "utf8" });
    if (shown.status === 0) return parsePolicy(String(shown.stdout));
  }
  throw new Error(`no merge policy at origin/main:${POLICY_PATH}`);
}

/** Open team/* PRs into main with their head and check rollup; the merge sweep and the runner's check wakes read this. */
export async function teamPrs(run: LandRun, cwd: string): Promise<Json[]> {
  const prs: Json[] = JSON.parse(await gh(run, cwd, ["pr", "list", "--state", "open", "--base", "main", "--limit", "50", "--json", "number,headRefName,headRefOid,isDraft,statusCheckRollup"]));
  return prs.filter((pr) => String(pr.headRefName).startsWith("team/") && SHA.test(pr.headRefOid));
}

/**
 * One pass over open team/* PRs into main, re-evaluated from scratch each tick, so a push is re-checked. A PR merges when
 * a task records "approved <its head sha>", every check on that head passed, no finding at or above blockSeverity is open,
 * and nothing needs the operator, or the operator answered Merge to the question naming that head. A ready PR whose head
 * lost its approval goes back to draft. `gh pr merge --rebase --match-head-commit` refuses a head that moved.
 */
export async function mergeSweep({ cwd, tasks, run = execRun, by = "merge-sweep" }: { cwd: string; tasks: Tasks; run?: LandRun; by?: string }): Promise<SweepAction[]> {
  const policy = await basePolicy(run, cwd);
  if (policy.mode === "disabled") return [];
  const live = policy.mode === "live";
  const out: SweepAction[] = [];
  for (const pr of await teamPrs(run, cwd)) {
    const task = approvedTask(tasks.list(), pr.headRefOid);
    if (!task) {
      if (!pr.isDraft && live) await gh(run, cwd, ["pr", "ready", String(pr.number), "--undo"]);
      out.push({ pr: pr.number, action: pr.isDraft ? "skipped" : live ? "withdrawn" : "would withdraw", detail: "no approval for this head" });
      continue;
    }
    const findings = openFindings(task, policy.blockSeverity);
    if (findings.length) { out.push({ pr: pr.number, task: task.id, action: "blocked", detail: `open findings: ${findings.join(", ")}` }); continue; }
    const checks = checkState(pr.statusCheckRollup);
    if (checks !== "success") { out.push({ pr: pr.number, task: task.id, action: "waiting", detail: `checks ${checks}` }); continue; }
    const listed = await gh(run, cwd, ["api", "--paginate", `repos/{owner}/{repo}/pulls/${pr.number}/files`, "--jq", ".[] | {filename, previous_filename, status, additions, deletions}"]);
    const changes: Change[] = listed.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const reasons = needsOperator(policy, changes);
    if (reasons.length) {
      const short = pr.headRefOid.slice(0, 12);
      const asked = String(task.question?.text ?? "").includes(short);
      const answer = asked ? task.question?.answer?.text : undefined;
      if (!asked) {
        if (live) await tasks.update(task.id, { ask: { text: `Merge #${pr.number} (${short})? It touches ${reasons.join(", ")}.`, by, options: [MERGE_OPTION, HOLD_OPTION] } });
        out.push({ pr: pr.number, task: task.id, action: live ? "asked" : "would ask", detail: reasons.join(", ") });
        continue;
      }
      if (answer !== MERGE_OPTION) { out.push({ pr: pr.number, task: task.id, action: "held", detail: answer ? `operator answered ${answer}` : "waiting for the operator" }); continue; }
    }
    const detail = reasons.length ? "operator approved" : "low risk";
    if (!live) { out.push({ pr: pr.number, task: task.id, action: "would merge", detail }); continue; }
    if (pr.isDraft) await gh(run, cwd, ["pr", "ready", String(pr.number)]);
    await gh(run, cwd, ["pr", "merge", String(pr.number), "--rebase", "--match-head-commit", pr.headRefOid]);
    await tasks.update(task.id, { status: "done", progress: { by, text: `merged #${pr.number} at ${pr.headRefOid}` } });
    out.push({ pr: pr.number, task: task.id, action: "merged", detail });
  }
  return out;
}
