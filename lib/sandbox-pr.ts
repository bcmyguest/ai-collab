// request_pr for a runner-owned session: the runner, which holds the host worktree and GitHub credentials, copies the
// sandbox's commits to the session's branch, pushes that branch and opens or updates its PR with gh. The sandbox never
// gets a remote or a token. The request and its answer ride the bus like fetch_origin (lib/fetch-origin.ts); a session
// no runner owns, or a runner that never answers, gets the operator's Create PR card instead (lib/pr-card.ts).
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { encodeEnvelope, parseWireEnvelope } from "./agui.ts";
import { broadcastTopic } from "./config.ts";
import { BRANCH, LandRefused, execRun, requestLand, type LandRun } from "./land.ts";
import { pollCached, publish, type Cfg } from "./messaging.ts";
import { requestPr } from "./pr-card.ts";

/** Branches request_pr never pushes: the operator lands them. */
export const PROTECTED_BRANCHES = new Set(["main", "master", "HEAD"]);
export const PR_NOTE_MAX = 500;
/** How long the agent waits for the runner to take the request before it falls back to the operator card. */
export const PR_ACK_SECONDS = 10;
export const PR_WAIT_SECONDS = 180;

/** The line every OpenShell session's first prompt (and the prompt after a pad restart) carries. */
export const SANDBOX_GIT_NOTE = "\n\n[ai-collab] This sandbox has no git remote: commit your work; use fetch_origin to rebase on origin/main; call request_pr with your test proof to push your branch and open its PR.";

export type PrRequestReason = "accepted" | "done" | "failed" | "not-owned";
export type PrRequestResult = { id: string; status: "done" | "failed" | "pending" | "card"; url?: string; created?: boolean; branch?: string; why?: string };
type Answer = { reason: PrRequestReason; url?: string; created?: boolean; branch?: string; why?: string };

/** Publish the request and return its id; the runner owning the session answers with pr-request-end. */
export async function publishPrRequest(cfg: Cfg, note: string): Promise<string> {
  if (!cfg.session) throw new Error("request_pr needs the session label");
  const id = randomBytes(6).toString("hex");
  await publish(cfg, broadcastTopic(cfg.project), encodeEnvelope("pr-request", {
    from: cfg.peer, session: cfg.session, id, note: String(note).slice(0, PR_NOTE_MAX), ts: new Date().toISOString(),
  }, cfg.wire), { title: "PR request" });
  return id;
}

/** The runner's answer: accepted at once, then done with the URL or failed with the reason; not-owned sends the agent to the card. */
export function prRequestEnd(cfg: { peer: string; wire: string }, id: string, answer: Answer): string {
  return encodeEnvelope("pr-request-end", { from: cfg.peer, id, ...answer, ts: new Date().toISOString() }, cfg.wire);
}

// Polls the topic for answers to id until one passes accept or the deadline; null on the deadline.
async function nextAnswer(cfg: Cfg, id: string, cursor: { at: string }, until: number, accept: (a: Answer) => boolean, signal?: AbortSignal): Promise<Answer | null> {
  const topic = broadcastTopic(cfg.project);
  for (;;) {
    for (const event of await pollCached(cfg, topic, cursor.at, signal).catch(() => [])) {
      cursor.at = event.id;
      const e = parseWireEnvelope(event.message);
      if (e?.kind !== "pr-request-end" || e.id !== id) continue;
      const answer: Answer = {
        reason: (["accepted", "done", "failed", "not-owned"].includes(e.reason as string) ? e.reason : "failed") as PrRequestReason,
        ...(typeof e.url === "string" ? { url: e.url } : {}),
        ...(typeof e.created === "boolean" ? { created: e.created } : {}),
        ...(typeof e.branch === "string" ? { branch: e.branch } : {}),
        ...(typeof e.why === "string" ? { why: e.why } : {}),
      };
      if (accept(answer)) return answer;
    }
    if (Date.now() >= until || signal?.aborted) return null;
    await delay(400, undefined, { signal }).catch(() => undefined);
  }
}

/**
 * request_pr from an agent. A runner-owned session (owned) asks its runner to push and open the PR and waits for the URL;
 * anything else, a runner that says it does not own the session, or one that never answers, posts the operator card.
 */
export async function requestSessionPr(cfg: Cfg, note: string, { harness = "", owned = false, ackSeconds = PR_ACK_SECONDS, seconds = PR_WAIT_SECONDS, signal }: {
  harness?: string; owned?: boolean; ackSeconds?: number; seconds?: number; signal?: AbortSignal;
} = {}): Promise<PrRequestResult> {
  const card = async (why: string): Promise<PrRequestResult> => ({ id: await requestPr(cfg, note, harness), status: "card", why });
  if (!owned) return card("not a runner-owned session: the operator opens the PR from the Create PR card");
  const cursor = { at: String(Math.floor(Date.now() / 1000) - 1) };
  const id = await publishPrRequest(cfg, note);
  const first = await nextAnswer(cfg, id, cursor, Date.now() + ackSeconds * 1000, () => true, signal);
  if (!first) return card("no runner answered: the operator opens the PR from the Create PR card");
  if (first.reason === "not-owned") return card(first.why || "the runner does not own this session");
  const end = first.reason === "accepted" ? await nextAnswer(cfg, id, cursor, Date.now() + seconds * 1000, (a) => a.reason !== "accepted", signal) : first;
  if (!end) return { id, status: "pending", why: "the runner is still pushing; its PR link will be posted to the channel" };
  const { reason, ...rest } = end;
  return { id, status: reason === "done" ? "done" : "failed", ...rest };
}

/** A branch request_pr may push: a valid name that is not main, master or a detached HEAD. */
export function pushableBranch(branch: string): boolean {
  return BRANCH.test(branch) && !PROTECTED_BRANCHES.has(branch) && !branch.includes("..");
}

/**
 * Host side: copies the sandbox commits to the worktree (syncBack), then pushes the worktree's branch and opens its PR
 * into main, or updates the open one's body. The note is the PR body; an empty note lets gh fill it from the commits.
 */
export async function pushSessionPr({ cwd, note = "", syncBack, run = execRun }: {
  cwd: string; note?: string; syncBack?: () => Promise<unknown>; run?: LandRun;
}): Promise<{ url: string; created: boolean; branch: string }> {
  const head = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8" });
  const branch = head.status === 0 ? head.stdout.trim() : "";
  if (!pushableBranch(branch)) throw new LandRefused(`refusing to push ${branch || "a worktree with no branch"}: ${PROTECTED_BRANCHES.has(branch) ? "the operator lands it" : "not a branch name request_pr pushes"}`);
  if (syncBack) await syncBack();
  const body = String(note).trim().slice(0, PR_NOTE_MAX);
  const opened = await requestLand(branch, { run, cwd, ...(body ? { description: body } : {}) });
  if (!opened.created && body) {
    const edited = await run("gh", ["pr", "edit", opened.url, "--body", body], { cwd, encoding: "utf8" });
    if (edited.status !== 0) throw new Error(`gh pr edit failed: ${(edited.stderr || "").trim().split("\n").pop() || `exit ${edited.status}`}`);
  }
  return { ...opened, branch };
}
