/**
 * Harness² v2 recorded verify (docs/harness2-v2.md step 2, Q3; docs/adr/0001).
 * Portable core: plain node ESM, no dependencies, nothing imported from the host project.
 * runVerify runs the declared checks (the prek `manual` stage) on a clean tree and returns the
 * output with the HEAD sha it ran on; formatRecord/upsertRecord put that record in a PR body;
 * checkRecord is the CI side, failing when the recorded sha is not the PR head or the checks failed.
 */
import { spawnSync } from "node:child_process";

export const VERIFY_ARGV = ["prek", "run", "--hook-stage", "manual", "--all-files"];
export const RECORD_START = "<!-- harness-verify:start -->";
export const RECORD_END = "<!-- harness-verify:end -->";
// GitHub caps a PR body at 65536 characters; the record keeps the tail of the output well under it.
const MAX_OUTPUT_CHARS = 20000;

function defaultExec(cmd, args, { cwd, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
  const stdout = `${r.stdout || ""}${r.stderr || ""}${r.error ? `${r.error.message}\n` : ""}`;
  return { status: r.status ?? (r.error ? 127 : 1), stdout };
}

/**
 * The command the checks run as: $HARNESS_VERIFY_CMD through sh when set, else the prek manual stage.
 */
export function verifyCommand(env = process.env) {
  const custom = env.HARNESS_VERIFY_CMD;
  return custom ? { cmd: "sh", args: ["-c", custom], label: custom } : { cmd: VERIFY_ARGV[0], args: VERIFY_ARGV.slice(1), label: VERIFY_ARGV.join(" ") };
}

/**
 * runVerify({cwd, env, exec}) -> {sha, exitCode, output, command} | {error}
 * Refuses an uncommitted tree and a HEAD that moves during the run: in either case the sha
 * would not name the code the checks saw.
 */
export function runVerify({ cwd = process.cwd(), env = process.env, exec = defaultExec } = {}) {
  const head = () => {
    const r = exec("git", ["rev-parse", "HEAD"], { cwd, env });
    return r.status === 0 ? r.stdout.trim() : "";
  };
  const sha = head();
  if (!sha) return { error: "harness verify: not a git repository with a commit" };
  const status = exec("git", ["status", "--porcelain", "--untracked-files=no"], { cwd, env });
  if (status.status !== 0) return { error: "harness verify: git status failed" };
  if (status.stdout.trim()) return { error: "harness verify: uncommitted changes; commit them so the recorded sha names what ran" };
  const { cmd, args, label } = verifyCommand(env);
  const run = exec(cmd, args, { cwd, env });
  const after = head();
  if (after !== sha) return { error: `harness verify: HEAD moved during the run (${sha} -> ${after || "none"}); run it again` };
  return { sha, exitCode: run.status, output: run.stdout, command: label };
}

function tail(output) {
  const text = String(output ?? "");
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const cut = text.slice(-MAX_OUTPUT_CHARS);
  const nl = cut.indexOf("\n");
  return `[... ${text.length - cut.length + nl + 1} earlier characters cut]\n${cut.slice(nl + 1)}`;
}

/** formatRecord({sha, exitCode, output, command}) -> the marked markdown block a PR body carries. */
export function formatRecord({ sha, exitCode, output, command }) {
  const body = tail(output).replace(/\n+$/, "");
  const longest = Math.max(0, ...(body.match(/`+/g) || []).map((m) => m.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [
    RECORD_START,
    "### Recorded verify",
    "",
    `- sha: \`${sha}\``,
    `- exit: ${exitCode}`,
    `- command: \`${command}\``,
    "",
    fence,
    body,
    fence,
    RECORD_END,
  ].join("\n");
}

function recordRange(body) {
  const start = body.indexOf(RECORD_START);
  if (start < 0) return null;
  const end = body.indexOf(RECORD_END, start);
  return end < 0 ? null : { start, end: end + RECORD_END.length };
}

/** parseRecord(body) -> {sha, exitCode} | null, read from the record's header lines. */
export function parseRecord(body) {
  if (typeof body !== "string") return null;
  const range = recordRange(body);
  if (!range) return null;
  const block = body.slice(range.start, range.end);
  const sha = block.match(/^- sha: `([0-9a-f]{7,64})`$/m);
  const exit = block.match(/^- exit: (-?\d+)$/m);
  if (!sha || !exit) return null;
  return { sha: sha[1], exitCode: Number(exit[1]) };
}

/** upsertRecord(body, block) -> body with block replacing an earlier record, else appended. */
export function upsertRecord(body, block) {
  const text = String(body ?? "");
  const range = recordRange(text);
  if (range) return `${text.slice(0, range.start)}${block}${text.slice(range.end)}`;
  const trimmed = text.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n\n${block}\n` : block;
}

/** checkRecord(body, headSha) -> {ok, reason}: passes only a passing record made at headSha. */
export function checkRecord(body, headSha) {
  const rec = parseRecord(body);
  if (!rec) return { ok: false, reason: "no recorded verify in the PR body; run `harness verify --pr <number>`" };
  if (!headSha) return { ok: false, reason: "no head sha to compare the recorded verify against" };
  if (rec.sha !== headSha) return { ok: false, reason: `recorded verify sha ${rec.sha} differs from the head ${headSha}; run \`harness verify --pr <number>\` on the head` };
  if (rec.exitCode !== 0) return { ok: false, reason: `recorded verify at ${rec.sha} failed with exit ${rec.exitCode}` };
  return { ok: true, reason: `recorded verify passed at ${rec.sha}` };
}
