/**
 * Pad freshness check (docs/roadmap.md stage 3, piece 6; MemTrace, arXiv 2610.04838): a pad written before a
 * sleep goes stale while other work lands. The runner stamps the worktree HEAD when it writes the runner sections
 * and re-checks it before injecting the pad; a moved HEAD prepends a block naming what the agent must re-check
 * instead of trusting the pad's old facts.
 */
import type { Pad } from "./pad.ts";

// Most changed files the block lists; the count still says how far HEAD moved.
const FRESH_FILES_MAX = 10;
// Short sha length in the block, git's own default.
const SHORT_SHA = 7;
// The verb a runner change line starts with; the rest of the line is the path it names.
const CHANGE_PATH = /^(?:Edited|Wrote)\s+/;

/** How the check runs git in the session's worktree: fixed args, resolved code and stdout, never rejects. */
export type FreshGit = (args: string[]) => Promise<{ code: number; stdout: string }>;

// A sha as the block shows it.
const short = (sha: string) => sha.slice(0, SHORT_SHA);

// A pad section as text; a missing or non-string one reads as empty.
const section = (pad: Pad | null, key: string): string => (typeof pad?.[key] === "string" ? (pad[key] as string) : "");

// True when a changes line names the file: equal paths, or one is the other's tail (absolute path vs repo-relative).
function mentions(changes: string, file: string): boolean {
  return changes.split("\n").some((line) => {
    const path = line.replace(CHANGE_PATH, "").trim();
    return path !== "" && (path === file || path.endsWith(`/${file}`) || file.endsWith(`/${path}`));
  });
}

/**
 * The Freshness block for one pad, or "" when there is nothing to say: no stamp, HEAD unchanged, or git failed.
 * At most three git calls: the current HEAD, the commits since the stamp, and the files the two commits differ in.
 * A --ancestry-path count of zero means the stamped commit is off this branch now (or gone): a rewritten branch.
 */
export async function padFreshness(pad: Pad | null, git: FreshGit): Promise<string> {
  const stamp = section(pad, "head");
  if (!stamp) return "";
  const head = await git(["rev-parse", "HEAD"]);
  const current = head.code === 0 ? head.stdout.trim() : "";
  if (!current || current === stamp) return "";
  const count = await git(["rev-list", "--count", "--ancestry-path", `${stamp}..${current}`]);
  const moved = count.code === 0 ? Number(count.stdout.trim()) : -1;
  const lines = [moved > 0
    ? `HEAD moved from ${short(stamp)} to ${short(current)} (${moved} commit${moved === 1 ? "" : "s"}) since this pad was written.`
    : `HEAD moved from ${short(stamp)} to ${short(current)} since this pad was written; the branch was rewritten.`];
  const diff = await git(["diff", "--name-only", stamp, current]);
  const touched = diff.code === 0 ? diff.stdout.split("\n").map((line) => line.trim()).filter(Boolean) : [];
  const overlap = touched.filter((file) => mentions(section(pad, "changes"), file)).slice(0, FRESH_FILES_MAX);
  if (overlap.length) lines.push(`Files changed since then that also appear in your Changes: ${overlap.join(", ")}`);
  if (section(pad, "verification").trim()) lines.push("Verification results predate HEAD; rerun them before relying on them.");
  return ["## Freshness", ...lines].join("\n");
}
