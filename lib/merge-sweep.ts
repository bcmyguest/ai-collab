// The factory's merge sweep, run on the host with gh: merges approved low-risk team PRs on a green head, and asks the
// operator on the task board before merging one the merge policy guards. Agents never merge. Shadow mode writes nothing: it logs what it would merge or ask.
import { checkState, execRun, type LandRun } from "./land.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- gh JSON and task records
type Json = any;
type Tasks = { list(): Json[]; update(id: string, patch: Json): Promise<Json> };

const SHA = /^[0-9a-f]{40}$/;
export const MERGE_OPTION = "Merge";
export const HOLD_OPTION = "Hold";

export const POLICY_PATH = ".ai-collab/factory/merge-policy.json";
export type Policy = { mode: "shadow" | "live"; guards: Array<{ pattern: RegExp; reason: string }> };

/** Parses the policy text; throws on anything malformed, so a bad policy merges nothing. */
export function parsePolicy(text: string): Policy {
  const raw = JSON.parse(text);
  if (raw?.mode !== "shadow" && raw?.mode !== "live") throw new Error("merge policy mode must be shadow or live");
  if (!Array.isArray(raw.guards) || !raw.guards.length) throw new Error("merge policy needs guards");
  return { mode: raw.mode, guards: raw.guards.map((guard: Json) => ({ pattern: new RegExp(String(guard.pattern)), reason: String(guard.reason) })) };
}

export type Verdict = { risky: false } | { risky: true; reasons: string[] };

/** Why a PR's changed files need the operator: risky paths, and tests that exist on main (a new test file is low risk). */
export function classify(policy: Policy, files: string[], existsOnMain: (path: string) => boolean): Verdict {
  const reasons = new Set<string>();
  for (const file of files) {
    for (const { pattern, reason } of policy.guards) if (pattern.test(file)) reasons.add(reason);
    if (/^test\//.test(file) && !/^test\/golden\//.test(file) && existsOnMain(file)) reasons.add("existing tests");
  }
  return reasons.size ? { risky: true, reasons: [...reasons] } : { risky: false };
}

/** The task whose progress approves this head: "approved <sha>" from the feature run's reviewer. */
export function approvedTask(tasks: Json[], headSha: string): Json | undefined {
  return tasks.find((task) => (task.progress ?? []).some((entry: Json) => new RegExp(`\\bapproved ${headSha}\\b`).test(String(entry.text ?? ""))));
}

async function gh(run: LandRun, cwd: string, argv: string[]): Promise<string> {
  const result = await run("gh", argv, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`gh ${argv.slice(0, 2).join(" ")} failed: ${String(result.stderr ?? "").trim().split("\n").at(-1) || `exit ${result.status}`}`);
  return String(result.stdout).trim();
}

export type SweepAction = { pr: number; task?: string; action: "merged" | "would merge" | "would ask" | "asked" | "held" | "waiting" | "skipped"; detail: string };

/**
 * One pass over open team/* PRs into main. A PR merges when a task records "approved <its head sha>", every check on that
 * head passed, and it is low risk, or the operator answered Merge on the task's question. `gh pr merge --rebase
 * --match-head-commit` refuses a head that moved. The merged task moves to done.
 */
export async function mergeSweep({ cwd, tasks, run = execRun, by = "merge-sweep" }: { cwd: string; tasks: Tasks; run?: LandRun; by?: string }): Promise<SweepAction[]> {
  // The policy on the base branch, never the PR's copy.
  await run("git", ["fetch", "--quiet", "origin", "main"], { cwd, encoding: "utf8" });
  const shown = await run("git", ["show", `origin/main:${POLICY_PATH}`], { cwd, encoding: "utf8" });
  if (shown.status !== 0) throw new Error(`no merge policy at origin/main:${POLICY_PATH}`);
  const policy = parsePolicy(String(shown.stdout));
  const prs: Json[] = JSON.parse(await gh(run, cwd, ["pr", "list", "--state", "open", "--base", "main", "--limit", "50", "--json", "number,headRefName,headRefOid,isDraft,files,statusCheckRollup"]));
  const out: SweepAction[] = [];
  for (const pr of prs) {
    if (!String(pr.headRefName).startsWith("team/") || !SHA.test(pr.headRefOid)) continue;
    const task = approvedTask(tasks.list(), pr.headRefOid);
    if (!task) { out.push({ pr: pr.number, action: "skipped", detail: "no approval for this head" }); continue; }
    const checks = checkState(pr.statusCheckRollup);
    if (checks !== "success") { out.push({ pr: pr.number, task: task.id, action: "waiting", detail: `checks ${checks}` }); continue; }
    const files: string[] = (pr.files ?? []).map((file: Json) => file.path);
    const existing = new Set<string>();
    for (const file of files.filter((path) => path.startsWith("test/"))) {
      if ((await run("git", ["cat-file", "-e", `origin/main:${file}`], { cwd, encoding: "utf8" })).status === 0) existing.add(file);
    }
    const verdict = classify(policy, files, (path) => existing.has(path));
    if (verdict.risky) {
      const short = pr.headRefOid.slice(0, 12);
      const asked = String(task.question?.text ?? "").includes(short);
      const answer = asked ? task.question?.answer?.text : undefined;
      if (!asked && policy.mode === "shadow") { out.push({ pr: pr.number, task: task.id, action: "would ask", detail: verdict.reasons.join(", ") }); continue; }
      if (!asked) {
        await tasks.update(task.id, { ask: { text: `Merge #${pr.number} (${short})? It touches ${verdict.reasons.join(", ")}.`, by, options: [MERGE_OPTION, HOLD_OPTION] } });
        out.push({ pr: pr.number, task: task.id, action: "asked", detail: verdict.reasons.join(", ") });
        continue;
      }
      if (answer !== MERGE_OPTION) { out.push({ pr: pr.number, task: task.id, action: "held", detail: answer ? `operator answered ${answer}` : "waiting for the operator" }); continue; }
    }
    if (policy.mode === "shadow") { out.push({ pr: pr.number, task: task.id, action: "would merge", detail: verdict.risky ? "operator approved" : "low risk" }); continue; }
    if (pr.isDraft) await gh(run, cwd, ["pr", "ready", String(pr.number)]);
    await gh(run, cwd, ["pr", "merge", String(pr.number), "--rebase", "--match-head-commit", pr.headRefOid]);
    await tasks.update(task.id, { status: "done", progress: { by, text: `merged #${pr.number} at ${pr.headRefOid}` } });
    out.push({ pr: pr.number, task: task.id, action: "merged", detail: verdict.risky ? "operator approved" : "low risk" });
  }
  return out;
}
