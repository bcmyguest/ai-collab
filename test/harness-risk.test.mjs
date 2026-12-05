import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatRecord } from "../harness-core/verify.mjs";
import {
  LEVELS,
  checkReviewer,
  checkVerdict,
  ciStateOf,
  decide,
  floor,
  gatherFacts,
  globToRegExp,
  loadRules,
  reviewStatus,
} from "../harness-core/risk.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHA = "d".repeat(40);
const RULES = loadRules(`
paths:
  high:
    - .github/workflows/**
    - harness-core/bin/**
  medium:
    - harness-core/**
    - lib/land*.ts
diff:
  medium: 200
  high: 800
checks:
  failed: high
  unverified: medium
`);

test("gatherFacts reads the full file list through gh api when the PR lists more files than gh returns", () => {
  const body = formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "prek run" });
  const gh = (args) => {
    if (args[0] === "api") return { status: 0, stdout: "docs/a.md\n.github/workflows/x.yml\n", stderr: "" };
    if (args[1] === "view") return { status: 0, stdout: JSON.stringify({ body, headRefOid: SHA, additions: 1, deletions: 0, changedFiles: 2, files: [{ path: "docs/a.md" }] }), stderr: "" };
    return { status: 0, stdout: "[]", stderr: "" };
  };
  const facts = gatherFacts({ pr: "9", gh });
  assert.deepEqual(facts.files, ["docs/a.md", ".github/workflows/x.yml"]);
  assert.equal(facts.truncated, false);
});

test("gatherFacts marks the listing truncated when the full list cannot be read, and floor fails closed", () => {
  const body = formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "prek run" });
  const gh = (args) => {
    if (args[0] === "api") return { status: 1, stdout: "", stderr: "rate limited" };
    if (args[1] === "view") return { status: 0, stdout: JSON.stringify({ body, headRefOid: SHA, additions: 1, deletions: 0, changedFiles: 150, files: [{ path: "docs/a.md" }] }), stderr: "" };
    return { status: 0, stdout: "[]", stderr: "" };
  };
  const facts = gatherFacts({ pr: "9", gh });
  assert.equal(facts.truncated, true);
  const f = floor(facts, RULES);
  assert.equal(f.level, "high");
  assert.ok(f.rules.some((r) => r.rule === "files:truncated"));
});

test("floor fails closed when the facts say the file listing is truncated", () => {
  const f = floor({ files: ["docs/a.md"], diffLines: 1, checksFailed: false, verifyOk: true, truncated: true }, RULES);
  assert.equal(f.level, "high");
});

test("the repo's .harness/risk.yaml loads and names every level it uses", () => {
  const rules = loadRules(readFileSync(path.join(ROOT, ".harness/risk.yaml"), "utf8"));
  assert.ok(rules.paths.high.length > 0, "high paths");
  assert.ok(rules.paths.medium.length > 0, "medium paths");
  for (const lvl of [rules.checks.failed, rules.checks.unverified]) assert.ok(LEVELS.includes(lvl));
  assert.ok(rules.diff.medium < rules.diff.high);
});

test("loadRules refuses an unknown level and a non-numeric diff threshold", () => {
  assert.throws(() => loadRules("paths:\n  urgent:\n    - x\n"), /level/);
  assert.throws(() => loadRules("diff:\n  medium: lots\n"), /number/);
});

test("globToRegExp: ** crosses directories, * does not", () => {
  assert.ok(globToRegExp(".github/workflows/**").test(".github/workflows/a/b.yml"));
  assert.ok(globToRegExp("lib/land*.ts").test("lib/land-cli.ts"));
  assert.ok(!globToRegExp("lib/land*.ts").test("lib/x/land-cli.ts"));
  assert.ok(globToRegExp("harness-core/**").test("harness-core/bin/harness.mjs"));
  assert.ok(!globToRegExp("harness-core/**").test("xharness-core/a.mjs"));
});

test("floor is low for a docs-only change that passed its checks and verify", () => {
  const f = floor({ files: ["docs/tasks.md"], diffLines: 12, checksFailed: false, verifyOk: true }, RULES);
  assert.equal(f.level, "low");
  assert.deepEqual(f.rules, []);
});

test("floor raises to the highest level a path rule sets and cites the file", () => {
  const f = floor({ files: ["docs/a.md", ".github/workflows/x.yml", "lib/land.ts"], diffLines: 5, checksFailed: false, verifyOk: true }, RULES);
  assert.equal(f.level, "high");
  assert.ok(f.rules.some((r) => r.level === "high" && /\.github\/workflows\/x\.yml/.test(r.detail)));
});

test("floor sets medium from a medium path, and from a diff at the medium threshold", () => {
  assert.equal(floor({ files: ["lib/land-cli.ts"], diffLines: 1, checksFailed: false, verifyOk: true }, RULES).level, "medium");
  assert.equal(floor({ files: ["docs/a.md"], diffLines: 200, checksFailed: false, verifyOk: true }, RULES).level, "medium");
  assert.equal(floor({ files: ["docs/a.md"], diffLines: 199, checksFailed: false, verifyOk: true }, RULES).level, "low");
  assert.equal(floor({ files: ["docs/a.md"], diffLines: 800, checksFailed: false, verifyOk: true }, RULES).level, "high");
});

test("floor takes the check results: a failed check is high, a missing verify is medium", () => {
  assert.equal(floor({ files: ["docs/a.md"], diffLines: 1, checksFailed: true, verifyOk: true }, RULES).level, "high");
  assert.equal(floor({ files: ["docs/a.md"], diffLines: 1, checksFailed: false, verifyOk: false }, RULES).level, "medium");
});

test("checkVerdict lets a reviewer raise the floor with a reason, and refuses a lower verdict", () => {
  const raised = checkVerdict({ floor: "low", verdict: "high", reason: "touches the merge path" });
  assert.equal(raised.ok, true);
  assert.equal(raised.level, "high");
  const lower = checkVerdict({ floor: "high", verdict: "low", reason: "looks fine" });
  assert.equal(lower.ok, false);
  assert.match(lower.reason, /never lower/);
  assert.equal(checkVerdict({ floor: "medium", verdict: "medium" }).ok, true);
});

test("checkVerdict refuses a raise that gives no reason, and an unknown level", () => {
  assert.equal(checkVerdict({ floor: "low", verdict: "medium", reason: "  " }).ok, false);
  assert.equal(checkVerdict({ floor: "low", verdict: "urgent", reason: "x" }).ok, false);
});

test("checkReviewer refuses a reviewer on the author's model and an unnamed author", () => {
  assert.equal(checkReviewer({ author: "opus", reviewer: "opus" }).ok, false);
  assert.equal(checkReviewer({ author: "Opus", reviewer: "opus" }).ok, false);
  assert.equal(checkReviewer({ author: "", reviewer: "halogen" }).ok, false);
  assert.equal(checkReviewer({ author: "opus", reviewer: "halogen" }).ok, true);
});

test("decide merges low and medium when CI is green and the verify matches", () => {
  assert.equal(decide({ level: "low", ciState: "passed", verifyOk: true }).action, "merge");
  assert.equal(decide({ level: "medium", ciState: "passed", verifyOk: true }).action, "merge");
});

test("decide sends high to the operator, and waits while CI or the verify is not ready", () => {
  assert.equal(decide({ level: "high", ciState: "passed", verifyOk: true }).action, "operator");
  assert.equal(decide({ level: "low", ciState: "waiting", verifyOk: true }).action, "wait");
  assert.equal(decide({ level: "low", ciState: "failed", verifyOk: true }).action, "wait");
  assert.equal(decide({ level: "medium", ciState: "passed", verifyOk: false }).action, "wait");
});

test("reviewStatus is pending for high (the operator decides) and success for low and medium", () => {
  assert.equal(reviewStatus("high").state, "pending");
  assert.equal(reviewStatus("medium").state, "success");
  assert.equal(reviewStatus("low").state, "success");
  assert.match(reviewStatus("high").description, /high/);
});

test("ciStateOf: waiting while pending or empty, failed on a fail or cancel, else passed", () => {
  assert.equal(ciStateOf([]), "waiting");
  assert.equal(ciStateOf([{ bucket: "pending" }, { bucket: "fail" }]), "waiting");
  assert.equal(ciStateOf([{ bucket: "pass" }, { bucket: "cancel" }]), "failed");
  assert.equal(ciStateOf([{ bucket: "pass" }, { bucket: "skipping" }]), "passed");
});

test("gatherFacts reads files, lines, checks and the recorded verify from gh", () => {
  const body = formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "prek run" });
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(" "));
    if (args[1] === "view") return { status: 0, stdout: JSON.stringify({ body, headRefOid: SHA, additions: 30, deletions: 4, files: [{ path: "lib/land.ts" }, { path: "docs/a.md" }] }), stderr: "" };
    return { status: 1, stdout: JSON.stringify([{ name: "test", bucket: "pass" }]), stderr: "" };
  };
  const facts = gatherFacts({ pr: "9", gh });
  assert.deepEqual(facts.files, ["lib/land.ts", "docs/a.md"]);
  assert.equal(facts.diffLines, 34);
  assert.equal(facts.checksFailed, false);
  assert.equal(facts.verifyOk, true);
  assert.equal(facts.ciState, "passed");
  assert.ok(calls.length >= 2);
});
