import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkRecord, formatRecord, parseRecord, runVerify, upsertRecord, VERIFY_ARGV } from "../harness-core/verify.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const BIN = fileURLToPath(new URL("../harness-core/bin/harness.mjs", import.meta.url));
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

// A fake exec: git answers from the given state, the check command answers with its status and output.
function fakeExec({ heads = [SHA], dirty = "", check = { status: 0, stdout: "lint....Passed\n" } } = {}) {
  const calls = [];
  let headCall = 0;
  const exec = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    if (cmd === "git" && args[0] === "rev-parse") return { status: 0, stdout: `${heads[Math.min(headCall++, heads.length - 1)]}\n` };
    if (cmd === "git" && args[0] === "status") return { status: 0, stdout: dirty };
    return check;
  };
  return { exec, calls };
}

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test("runVerify runs the prek manual stage and records HEAD sha, exit code and output", () => {
  const { exec, calls } = fakeExec();
  const r = runVerify({ cwd: "/repo", exec });
  assert.deepEqual(VERIFY_ARGV, ["prek", "run", "--hook-stage", "manual", "--all-files"]);
  assert.ok(calls.includes(VERIFY_ARGV.join(" ")), calls.join("; "));
  assert.equal(r.sha, SHA);
  assert.equal(r.exitCode, 0);
  assert.match(r.output, /lint\.+Passed/);
  assert.equal(r.error, undefined);
});

test("runVerify records a failing check with its exit code", () => {
  const { exec } = fakeExec({ check: { status: 1, stdout: "typecheck....Failed\n" } });
  const r = runVerify({ cwd: "/repo", exec });
  assert.equal(r.exitCode, 1);
  assert.equal(r.sha, SHA);
});

test("runVerify refuses a dirty tree: the sha would not name what ran", () => {
  const { exec, calls } = fakeExec({ dirty: " M lib/x.ts\n" });
  const r = runVerify({ cwd: "/repo", exec });
  assert.match(r.error, /uncommitted/);
  assert.ok(!calls.includes(VERIFY_ARGV.join(" ")), "checks must not run");
});

test("runVerify counts untracked files as uncommitted: they can change what the checks saw", () => {
  const { exec, calls } = fakeExec({ dirty: "?? lib/new.ts\n" });
  const r = runVerify({ cwd: "/repo", exec });
  const statusCall = calls.find((c) => c.startsWith("git status"));
  assert.ok(statusCall && !statusCall.includes("untracked-files=no"), String(statusCall));
  assert.match(r.error, /uncommitted/);
  assert.ok(!calls.includes(VERIFY_ARGV.join(" ")), "checks must not run");
});

test("runVerify refuses when HEAD moves during the run", () => {
  const { exec } = fakeExec({ heads: [SHA, OTHER] });
  const r = runVerify({ cwd: "/repo", exec });
  assert.match(r.error, /HEAD moved/);
});

test("formatRecord and parseRecord round-trip sha and exit code", () => {
  const block = formatRecord({ sha: SHA, exitCode: 0, output: "ok\n", command: VERIFY_ARGV.join(" ") });
  assert.deepEqual(parseRecord(`intro\n\n${block}\n`), { sha: SHA, exitCode: 0 });
  assert.equal(parseRecord("no record here"), null);
  assert.equal(parseRecord(null), null);
});

test("formatRecord fences output that itself holds backtick fences", () => {
  const block = formatRecord({ sha: SHA, exitCode: 0, output: "````\ninner\n````\n", command: "x" });
  assert.match(block, /^`{5,}$/m);
  assert.deepEqual(parseRecord(block), { sha: SHA, exitCode: 0 });
});

test("formatRecord keeps the tail of a long output under the PR body limit", () => {
  const output = Array.from({ length: 50000 }, (_, i) => `line ${i}`).join("\n");
  const block = formatRecord({ sha: SHA, exitCode: 0, output, command: "x" });
  assert.ok(block.length < 30000, String(block.length));
  assert.match(block, /line 49999/);
  assert.doesNotMatch(block, /line 0\n/);
});

test("upsertRecord appends once and then replaces the earlier record", () => {
  const a = formatRecord({ sha: SHA, exitCode: 0, output: "a", command: "x" });
  const b = formatRecord({ sha: OTHER, exitCode: 1, output: "b", command: "x" });
  const once = upsertRecord("## Intent\nthing", a);
  assert.match(once, /^## Intent\nthing\n\n/);
  const twice = upsertRecord(once, b);
  assert.equal(twice.split("harness-verify:start").length, 2);
  assert.deepEqual(parseRecord(twice), { sha: OTHER, exitCode: 1 });
  assert.match(twice, /^## Intent\nthing/);
  assert.equal(upsertRecord("", a), a);
});

test("checkRecord passes only a passing record for the head sha", () => {
  const ok = formatRecord({ sha: SHA, exitCode: 0, output: "", command: "x" });
  assert.deepEqual(checkRecord(ok, SHA), { ok: true, reason: `recorded verify passed at ${SHA}` });
  assert.match(checkRecord(ok, OTHER).reason, /differs from the head/);
  assert.equal(checkRecord(ok, OTHER).ok, false);
  assert.match(checkRecord("", SHA).reason, /no recorded verify/);
  const failed = formatRecord({ sha: SHA, exitCode: 2, output: "", command: "x" });
  assert.match(checkRecord(failed, SHA).reason, /exit 2/);
  assert.equal(checkRecord(ok, "").ok, false);
});

test("harness verify --check reads a GitHub pull_request event", (t) => {
  const dir = tempDir(t, "harness-verify-");
  const event = path.join(dir, "event.json");
  const body = `## Testing\n\n${formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "x" })}\n`;
  writeFileSync(event, JSON.stringify({ pull_request: { body, head: { sha: SHA } } }));
  const pass = spawnSync(process.execPath, [BIN, "verify", "--check", "--event", event], { encoding: "utf8" });
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /passed/);
  writeFileSync(event, JSON.stringify({ pull_request: { body, head: { sha: OTHER } } }));
  const fail = spawnSync(process.execPath, [BIN, "verify", "--check", "--event", event], { encoding: "utf8" });
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /differs from the head/);
});

test("harness verify --body-file records into the file in a real repo", (t) => {
  const dir = tempDir(t, "harness-verify-repo-");
  git(dir, "init", "-q");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  const head = git(dir, "rev-parse", "HEAD");
  const bodyFile = path.join(dir, "..", `${path.basename(dir)}-body.md`);
  t.after(() => { try { spawnSync("rm", ["-f", bodyFile]); } catch { /* gone */ } });
  writeFileSync(bodyFile, "## Intent\nx\n");
  // HARNESS_VERIFY_CMD stands in for prek, which CI and this test do not install.
  const env = { ...process.env, HARNESS_VERIFY_CMD: `${process.execPath} -e "console.log('all checks passed')"` };
  const r = spawnSync(process.execPath, [BIN, "verify", "--body-file", bodyFile], { cwd: dir, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  const body = readFileSync(bodyFile, "utf8");
  assert.deepEqual(parseRecord(body), { sha: head, exitCode: 0 });
  assert.match(body, /all checks passed/);
  assert.match(body, /^## Intent\nx/);
  const check = spawnSync(process.execPath, [BIN, "verify", "--check", "--body-file", bodyFile, "--sha", head], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
});

test("harness verify exits non-zero and still records when a check fails", (t) => {
  const dir = tempDir(t, "harness-verify-fail-");
  git(dir, "init", "-q");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  const env = { ...process.env, HARNESS_VERIFY_CMD: `${process.execPath} -e "process.exit(3)"` };
  const r = spawnSync(process.execPath, [BIN, "verify"], { cwd: dir, encoding: "utf8", env });
  assert.equal(r.status, 3);
  assert.equal(parseRecord(r.stdout).exitCode, 3);
});

test("the recorded-verify CI job stays strict and runs only when the repo turns it on", () => {
  const wf = readFileSync(fileURLToPath(new URL("../.github/workflows/recorded-verify.yml", import.meta.url)), "utf8");
  // Until land and request_pr write a record, an always-on check would fail every PR; HARNESS_VERIFY_REQUIRED turns it on.
  // The guard sits in the step, not on the job: a skipped job reports SKIPPED, which lib/land.ts checkOutcome counts as failure.
  assert.doesNotMatch(wf, /^\s+if:/m);
  assert.match(wf, /REQUIRED: \$\{\{ vars\.HARNESS_VERIFY_REQUIRED \}\}/);
  assert.match(wf, /if \[ "\$REQUIRED" != true \]; then echo 'recorded-verify: off[^']*'; exit 0; fi/);
  assert.match(wf, /harness\.mjs verify --check --event "\$GITHUB_EVENT_PATH"/);
  assert.doesNotMatch(wf, /continue-on-error/);
  assert.match(wf, /types: \[opened, edited, synchronize, reopened\]/);
});
