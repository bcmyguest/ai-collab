/**
 * Harness² v2 risk floor and gating review (docs/harness2-v2.md step 4, R2.1-R2.3, R3.2).
 * Portable core: plain node ESM, no dependencies, needs only git and gh (and reads recorded verify from verify.mjs).
 * floor() sets the minimum risk level from facts a script can read; checkVerdict() lets a reviewer on
 * another model raise that floor, never lower it; decide() says whether the level merges on its own
 * or waits for the operator.
 */
import { spawnSync } from "node:child_process";
import { checkRecord } from "./verify.mjs";

export const LEVELS = ["low", "medium", "high"];
const RANK = Object.fromEntries(LEVELS.map((l, i) => [l, i]));
export const RISK_FILE = ".harness/risk.yaml";

function assertLevel(level, where) {
  if (!LEVELS.includes(level)) throw new Error(`risk.yaml: ${where} names an unknown level ${JSON.stringify(level)} (use low, medium or high)`);
  return level;
}

function scalar(text) {
  const v = text.trim().replace(/^(["'])(.*)\1$/, "$2");
  return /^\d+$/.test(v) ? Number(v) : v;
}

/**
 * parseRiskFile(text) -> nested objects and lists. A small YAML subset, so the core needs no dependency:
 * "key: value" lines, "key:" opening an indented block, and "- item" lists indented under their key.
 * Comments start with "#" at the line start or after a space.
 */
export function parseRiskFile(text) {
  const root = {};
  const stack = [{ indent: -1, node: root }];
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/(^|\s)#.*$/, "").replace(/\s+$/, "");
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    while (stack.length > 1 && stack.at(-1).indent >= indent) stack.pop();
    const top = stack.at(-1);
    if (body.startsWith("- ")) {
      if (top.placeholder) {
        top.node = [];
        top.parent[top.key] = top.node;
        top.placeholder = false;
      }
      if (!Array.isArray(top.node)) throw new Error(`risk.yaml: list item without a key: ${body}`);
      top.node.push(scalar(body.slice(2)));
      continue;
    }
    const m = body.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m || Array.isArray(top.node)) throw new Error(`risk.yaml: cannot read line: ${body}`);
    if (m[2] === "") {
      const child = {};
      top.node[m[1]] = child;
      stack.push({ indent, node: child, parent: top.node, key: m[1], placeholder: true });
    } else {
      top.node[m[1]] = scalar(m[2]);
    }
  }
  return root;
}

/**
 * loadRules(text) -> {paths: {level: [glob]}, diff: {medium, high}, checks: {failed, unverified}}.
 * Missing sections are empty: no path rule, no diff threshold, and the check defaults below.
 */
export function loadRules(text) {
  const raw = parseRiskFile(text);
  const paths = {};
  for (const [level, globs] of Object.entries(raw.paths ?? {})) {
    assertLevel(level, "paths");
    paths[level] = Array.isArray(globs) ? globs.map(String) : [String(globs)];
  }
  const diff = {};
  for (const [level, n] of Object.entries(raw.diff ?? {})) {
    assertLevel(level, "diff");
    if (typeof n !== "number") throw new Error(`risk.yaml: diff.${level} must be a number of changed lines`);
    diff[level] = n;
  }
  const checks = { failed: "high", unverified: "medium", ...(raw.checks ?? {}) };
  assertLevel(checks.failed, "checks.failed");
  assertLevel(checks.unverified, "checks.unverified");
  return { paths, diff, checks };
}

/** globToRegExp(glob): "*" stays in one path segment, "**" crosses directories. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") {
      re += "[^/]*";
    } else {
      re += c.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * floor({files, diffLines, checksFailed, verifyOk}, rules) -> {level, rules: [{rule, level, detail}]}
 * The level is the highest one any fired rule sets; no rule fired is low. Each fired rule says why.
 */
export function floor({ files = [], diffLines = 0, checksFailed = false, verifyOk = true, truncated = false }, rules) {
  const fired = [];
  // A listing that is not the whole PR can hide a high path, so it fails closed.
  if (truncated) fired.push({ rule: "files:truncated", level: "high", detail: "the PR's file list is incomplete; the floor fails closed" });
  for (const [level, globs] of Object.entries(rules.paths)) {
    for (const file of files) {
      const glob = globs.find((g) => globToRegExp(g).test(file));
      if (glob) fired.push({ rule: `paths:${level}`, level, detail: `${file} matches ${glob}` });
    }
  }
  for (const level of ["medium", "high"]) {
    const limit = rules.diff[level];
    if (limit !== undefined && diffLines >= limit) fired.push({ rule: `diff:${level}`, level, detail: `${diffLines} changed lines, at or over ${limit}` });
  }
  if (checksFailed) fired.push({ rule: "checks:failed", level: rules.checks.failed, detail: "a check failed" });
  if (!verifyOk) fired.push({ rule: "checks:unverified", level: rules.checks.unverified, detail: "no passing recorded verify at the head" });
  const level = fired.reduce((max, r) => (RANK[r.level] > RANK[max] ? r.level : max), "low");
  return { level, rules: fired };
}

/**
 * checkVerdict({floor, verdict, reason}) -> {ok, level, reason}
 * A reviewer may set the level at or above the floor. A raise must cite why; a lower verdict is refused.
 */
export function checkVerdict({ floor: base, verdict, reason }) {
  if (!LEVELS.includes(verdict)) return { ok: false, reason: `unknown level ${JSON.stringify(verdict)}` };
  if (RANK[verdict] < RANK[base]) return { ok: false, reason: `refused: the floor is ${base}; a reviewer may raise the risk, never lower it` };
  if (RANK[verdict] > RANK[base] && !String(reason ?? "").trim()) return { ok: false, reason: "a raise above the floor must cite why" };
  return { ok: true, level: verdict, reason: String(reason ?? "") };
}

/** checkReviewer({author, reviewer}) -> {ok, reason}: the reviewer runs on a model other than the author's. */
export function checkReviewer({ author, reviewer }) {
  const a = String(author ?? "").trim().toLowerCase();
  const r = String(reviewer ?? "").trim().toLowerCase();
  if (!a) return { ok: false, reason: "name the author's model so the reviewer can differ from it" };
  if (!r) return { ok: false, reason: "name the reviewer's model" };
  if (a === r) return { ok: false, reason: `the reviewer must run on a model other than the author's (${r})` };
  return { ok: true, reason: `reviewer ${r} differs from author ${a}` };
}

/** ciStateOf(checks) -> "waiting" while a check is pending or none reported, "failed" on a fail or cancel, else "passed". */
export function ciStateOf(checks) {
  if (!checks.length || checks.some((c) => c.bucket === "pending")) return "waiting";
  if (checks.some((c) => c.bucket === "fail" || c.bucket === "cancel")) return "failed";
  return "passed";
}

/**
 * decide({level, ciState, verifyOk}) -> {action, reason}
 * action: "merge" (low or medium, CI green, verify matches), "operator" (high waits for the operator), "wait".
 */
export function decide({ level, ciState, verifyOk }) {
  if (ciState !== "passed") return { action: "wait", reason: `CI is ${ciState}` };
  if (!verifyOk) return { action: "wait", reason: "the recorded verify does not match the head" };
  if (level === "high") return { action: "operator", reason: "high risk waits for the operator" };
  return { action: "merge", reason: `${level} risk: CI green and verify matches` };
}

/** reviewStatus(level) -> the harness/review commit status: pending for high (the operator decides), else success. */
export function reviewStatus(level) {
  if (level === "high") return { state: "pending", description: "risk high: waits for the operator" };
  return { state: "success", description: `risk ${level}: reviewed` };
}

function defaultGh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 127, stdout: r.stdout || "", stderr: r.stderr || r.error?.message || "" };
}

/**
 * gatherFacts({pr, gh}) -> {sha, files, diffLines, checks, ciState, checksFailed, verifyOk, verifyReason}
 * Reads the PR's files and line counts, its checks and its recorded verify through gh.
 */
export function gatherFacts({ pr, gh = defaultGh }) {
  const view = gh(["pr", "view", String(pr), "--json", "body,headRefOid,files,additions,deletions,changedFiles"]);
  if (view.status !== 0) throw new Error(`gh pr view ${pr} failed: ${(view.stderr || view.stdout).trim()}`);
  const v = JSON.parse(view.stdout);
  // gh pr checks exits 1 on a failed check and 8 on a pending one; the JSON is still on stdout.
  const ch = gh(["pr", "checks", String(pr), "--json", "name,bucket"]);
  let checks = [];
  try {
    checks = JSON.parse(ch.stdout);
  } catch {
    if (!/no checks reported/i.test(`${ch.stderr}${ch.stdout}`)) throw new Error(`gh pr checks ${pr} failed: ${(ch.stderr || ch.stdout).trim()}`);
  }
  const verify = checkRecord(v.body || "", v.headRefOid || "");
  // gh pr view lists at most 100 files; read the rest through the paginated files endpoint.
  const listed = (v.files || []).map((f) => f.path);
  const total = Number(v.changedFiles ?? listed.length);
  let files = listed;
  let truncated = false;
  if (total > listed.length) {
    const api = gh(["api", "--paginate", `repos/{owner}/{repo}/pulls/${pr}/files`, "--jq", ".[].filename"]);
    if (api.status === 0) files = api.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
    if (api.status !== 0 || files.length < total) truncated = true;
  }
  return {
    sha: v.headRefOid || "",
    files,
    truncated,
    diffLines: (v.additions || 0) + (v.deletions || 0),
    checks,
    ciState: ciStateOf(checks),
    checksFailed: checks.some((c) => c.bucket === "fail" || c.bucket === "cancel"),
    verifyOk: verify.ok,
    verifyReason: verify.reason,
  };
}
