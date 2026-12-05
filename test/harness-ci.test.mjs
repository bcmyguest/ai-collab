import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classify, runIdFromLink, tick, EXIT } from "../harness-core/ci.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const BIN = fileURLToPath(new URL("../harness-core/bin/harness.mjs", import.meta.url));
const SHA = "c".repeat(40);
const link = (run, job = 1) => `https://github.com/o/r/actions/runs/${run}/job/${job}`;

test("runIdFromLink reads the run id from a check link, null for a non-Actions check", () => {
  assert.equal(runIdFromLink(link(42, 7)), "42");
  assert.equal(runIdFromLink("https://danger.example/status"), null);
  assert.equal(runIdFromLink(undefined), null);
});

test("classify waits while any check is pending, even when another already failed", () => {
  const r = classify({
    checks: [
      { name: "test", bucket: "pending", link: link(1) },
      { name: "lint", bucket: "fail", link: link(2) },
    ],
    runs: [],
  });
  assert.equal(r.state, "waiting");
  assert.deepEqual(r.pending, ["test"]);
});

test("classify waits when no check has reported yet", () => {
  assert.equal(classify({ checks: [], runs: [] }).state, "waiting");
});

test("classify passes when every check passed or was skipped", () => {
  const r = classify({
    checks: [
      { name: "test", bucket: "pass", link: link(1) },
      { name: "docs", bucket: "skipping", link: link(2) },
    ],
    runs: [],
  });
  assert.equal(r.state, "passed");
});

test("classify calls a failure a flake when a sibling run of the same workflow and commit passed", () => {
  const r = classify({
    checks: [{ name: "test", bucket: "fail", link: link(10) }],
    runs: [
      { databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 1, event: "pull_request" },
      { databaseId: 11, workflowName: "ci", conclusion: "success", attempt: 1, event: "push" },
    ],
  });
  assert.equal(r.state, "rerun");
  assert.deepEqual(r.rerun, ["10"]);
  assert.deepEqual(r.real, []);
});

test("classify calls a failure real when no sibling run passed", () => {
  const r = classify({
    checks: [{ name: "test", bucket: "fail", link: link(10) }],
    runs: [
      { databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 1 },
      { databaseId: 12, workflowName: "other", conclusion: "success", attempt: 1 },
    ],
  });
  assert.equal(r.state, "failed");
  assert.deepEqual(r.real.map((f) => f.name), ["test"]);
  assert.deepEqual(r.rerun, []);
});

test("classify reruns a flake only once: a failed second attempt is real", () => {
  const r = classify({
    checks: [{ name: "test", bucket: "fail", link: link(10) }],
    runs: [
      { databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 2 },
      { databaseId: 11, workflowName: "ci", conclusion: "success", attempt: 1 },
    ],
  });
  assert.equal(r.state, "failed");
  assert.deepEqual(r.rerun, []);
});

test("classify treats a cancelled check and a non-Actions failure as real", () => {
  const r = classify({
    checks: [
      { name: "build", bucket: "cancel", link: link(20) },
      { name: "danger", bucket: "fail", link: "https://danger.example/x" },
    ],
    runs: [{ databaseId: 20, workflowName: "build", conclusion: "cancelled", attempt: 1 }],
  });
  assert.equal(r.state, "failed");
  assert.deepEqual(r.real.map((f) => f.name).sort(), ["build", "danger"]);
});

test("classify reruns flakes and still wakes the author when a real failure sits beside them", () => {
  const r = classify({
    checks: [
      { name: "test", bucket: "fail", link: link(10) },
      { name: "lint", bucket: "fail", link: link(30) },
    ],
    runs: [
      { databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 1 },
      { databaseId: 11, workflowName: "ci", conclusion: "success", attempt: 1 },
      { databaseId: 30, workflowName: "lint", conclusion: "failure", attempt: 1 },
    ],
  });
  assert.equal(r.state, "failed");
  assert.deepEqual(r.rerun, ["10"]);
  assert.deepEqual(r.real.map((f) => f.name), ["lint"]);
});

// A fake gh: answers from a table of argv prefixes and records every call.
function fakeGh(table) {
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(" "));
    for (const [prefix, answer] of table) if (args.join(" ").startsWith(prefix)) return typeof answer === "function" ? answer(args) : answer;
    return { status: 1, stdout: `unexpected gh ${args.join(" ")}` };
  };
  return { gh, calls };
}
const json = (v, status = 0) => ({ status, stdout: JSON.stringify(v) });

test("tick reruns a flake's failed jobs and reports waiting", () => {
  const { gh, calls } = fakeGh([
    ["pr view 7", json({ headRefOid: SHA })],
    ["pr checks 7", json([{ name: "test", bucket: "fail", link: link(10) }], 1)],
    ["run list", json([
      { databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 1 },
      { databaseId: 11, workflowName: "ci", conclusion: "success", attempt: 1 },
    ])],
    ["run rerun 10 --failed", { status: 0, stdout: "" }],
  ]);
  const r = tick({ pr: "7", gh });
  assert.equal(r.exitCode, EXIT.waiting);
  assert.ok(calls.includes("run rerun 10 --failed"), calls.join("; "));
  assert.ok(calls.some((c) => c.startsWith("run list") && c.includes(`--commit ${SHA}`)), calls.join("; "));
});

test("tick wakes the author on a real failure with the failing log excerpt", () => {
  const log = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
  const { gh, calls } = fakeGh([
    ["pr view 7", json({ headRefOid: SHA })],
    ["pr checks 7", json([{ name: "test", bucket: "fail", link: link(10) }], 1)],
    ["run list", json([{ databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 1 }])],
    ["run view 10 --log-failed", { status: 0, stdout: log }],
  ]);
  const r = tick({ pr: "7", gh });
  assert.equal(r.exitCode, EXIT.needsAgent);
  assert.ok(!calls.some((c) => c.startsWith("run rerun")), "a real failure is not rerun");
  assert.equal(r.real[0].name, "test");
  assert.match(r.real[0].excerpt, /line 199$/);
  assert.doesNotMatch(r.real[0].excerpt, /line 0\n/);
});

test("tick exits 0 when every check passed and waits while one is pending", () => {
  const pass = fakeGh([
    ["pr view 7", json({ headRefOid: SHA })],
    ["pr checks 7", json([{ name: "test", bucket: "pass", link: link(10) }])],
    ["run list", json([])],
  ]);
  assert.equal(tick({ pr: "7", gh: pass.gh }).exitCode, EXIT.done);
  const wait = fakeGh([
    ["pr view 7", json({ headRefOid: SHA })],
    ["pr checks 7", json([{ name: "test", bucket: "pending", link: link(10) }], 8)],
    ["run list", json([])],
  ]);
  assert.equal(tick({ pr: "7", gh: wait.gh }).exitCode, EXIT.waiting);
});

test("tick reports a gh error as exit 2", () => {
  const { gh } = fakeGh([["pr view 7", { status: 1, stdout: "HTTP 401" }]]);
  const r = tick({ pr: "7", gh });
  assert.equal(r.exitCode, EXIT.error);
  assert.match(r.error, /HTTP 401/);
});

// The CLI against a gh on PATH that answers from a JSON fixture.
function cliEnv(dir, fixture) {
  const bin = path.join(dir, "bin");
  spawnSync("mkdir", ["-p", bin]);
  writeFileSync(path.join(dir, "fixture.json"), JSON.stringify(fixture));
  const script = path.join(bin, "gh");
  writeFileSync(
    script,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(${JSON.stringify(path.join(dir, "calls.log"))}, args + "\\n");
const table = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(dir, "fixture.json"))}, "utf8"));
const hit = table.find(([p]) => args.startsWith(p));
if (!hit) { process.stderr.write("unexpected " + args); process.exit(1); }
process.stdout.write(hit[1].stdout);
process.exit(hit[1].status);
`,
  );
  chmodSync(script, 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}

test("harness ci --once exits 10 and prints the failing check and its log on a real failure", () => {
  const dir = tempDir(fileEnd, "harness-ci-");
  const env = cliEnv(dir, [
    ["pr view 7", json({ headRefOid: SHA })],
    ["pr checks 7", json([{ name: "test", bucket: "fail", link: link(10) }], 1)],
    ["run list", json([{ databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 1 }])],
    ["run view 10 --log-failed", { status: 0, stdout: "AssertionError: boom\n" }],
  ]);
  const r = spawnSync(process.execPath, [BIN, "ci", "7", "--once"], { env, encoding: "utf8" });
  assert.equal(r.status, 10, r.stdout + r.stderr);
  assert.match(r.stdout, /fail\s+test/);
  assert.match(r.stdout, /AssertionError: boom/);
});

test("harness ci --json prints the tick result as JSON", () => {
  const dir = tempDir(fileEnd, "harness-ci-");
  const env = cliEnv(dir, [
    ["pr view 7", json({ headRefOid: SHA })],
    ["pr checks 7", json([{ name: "test", bucket: "pass", link: link(10) }])],
    ["run list", json([])],
  ]);
  const r = spawnSync(process.execPath, [BIN, "ci", "7", "--json"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.state, "passed");
  assert.equal(out.sha, SHA);
});

test("harness ci loops until the flake's rerun passes", () => {
  const dir = tempDir(fileEnd, "harness-ci-");
  const env = cliEnv(dir, [
    ["pr view 7", json({ headRefOid: SHA })],
    ["pr checks 7", json([{ name: "test", bucket: "fail", link: link(10) }], 1)],
    ["run list", json([
      { databaseId: 10, workflowName: "ci", conclusion: "failure", attempt: 1 },
      { databaseId: 11, workflowName: "ci", conclusion: "success", attempt: 1 },
    ])],
    ["run rerun 10 --failed", { status: 0, stdout: "" }],
  ]);
  // After the rerun the fixture flips the check to pass, as GitHub would once attempt 2 succeeds.
  const fixture = path.join(dir, "fixture.json");
  const ghPath = path.join(dir, "bin", "gh");
  const src = readFileSync(ghPath, "utf8").replace(
    'process.stdout.write(hit[1].stdout);',
    `if (args.startsWith("run rerun")) { const t = JSON.parse(fs.readFileSync(${JSON.stringify(fixture)}, "utf8")); t[1][1] = { status: 0, stdout: JSON.stringify([{ name: "test", bucket: "pass", link: "${link(10)}" }]) }; fs.writeFileSync(${JSON.stringify(fixture)}, JSON.stringify(t)); }
process.stdout.write(hit[1].stdout);`,
  );
  writeFileSync(ghPath, src);
  const r = spawnSync(process.execPath, [BIN, "ci", "7", "--interval", "0"], { env, encoding: "utf8", timeout: 20000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const calls = readFileSync(path.join(dir, "calls.log"), "utf8").split("\n");
  assert.equal(calls.filter((c) => c.startsWith("run rerun")).length, 1);
  assert.match(r.stdout, /rerun/);
});

test("harness ci without a PR number exits 2 with usage", () => {
  const r = spawnSync(process.execPath, [BIN, "ci"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: harness ci/);
});
