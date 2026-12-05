import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatRecord } from "../harness-core/verify.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "harness-core/bin/harness.mjs");
const SHA = "e".repeat(40);

// A fake gh on PATH: answers from fixture files in the test's dir and logs the writes.
function fakeGh(fx) {
  const dir = mkdtempSync(path.join(tmpdir(), "harness-risk-"));
  const gh = path.join(dir, "gh");
  writeFileSync(gh, `#!/bin/sh
FX="${dir}"
echo "$*" >> "$FX/calls.log"
case "$1 $2" in
  "pr view") cat "$FX/view.json" ;;
  "pr checks") cat "$FX/checks.json" ;;
  "repo view") echo "o/r" ;;
  "pr comment") cat > "$FX/comment.md" ;;
  *) case "$*" in
       *"commits/"*"/statuses"*) cat "$FX/statuses.json" ;;
       *) echo ok ;;
     esac ;;
esac
`);
  chmodSync(gh, 0o755);
  for (const [name, value] of Object.entries(fx)) writeFileSync(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  return dir;
}

function harness(dir, args) {
  return spawnSync("node", [BIN, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
}

const verifyBody = formatRecord({ sha: SHA, exitCode: 0, output: "ok", command: "prek run" });
const view = (files, body = verifyBody) => ({ body, headRefOid: SHA, additions: 10, deletions: 2, files: files.map((path) => ({ path })) });
const green = [{ name: "test", bucket: "pass" }];

test("harness risk --json prints the floor and the rule that set it", () => {
  const dir = fakeGh({ "view.json": view(["lib/land.ts"]), "checks.json": green });
  const r = harness(dir, ["risk", "7", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.level, "high");
  assert.equal(out.sha, SHA);
  assert.ok(out.rules.some((x) => x.rule === "paths:high"));
});

test("harness review refuses a reviewer on the author's model and a lower verdict than the floor", () => {
  const dir = fakeGh({ "view.json": view([".github/workflows/x.yml"]), "checks.json": green });
  const same = harness(dir, ["review", "7", "--level", "high", "--reason", "x", "--author", "opus", "--reviewer", "Opus", "--dry-run"]);
  assert.equal(same.status, 2);
  assert.match(same.stderr, /other than the author/);
  const lower = harness(dir, ["review", "7", "--level", "low", "--reason", "fine", "--author", "opus", "--reviewer", "halogen", "--dry-run"]);
  assert.equal(lower.status, 1);
  assert.match(lower.stderr, /never lower/);
});

test("harness review posts the comment and the harness/review status carrying the risk", () => {
  const dir = fakeGh({ "view.json": view(["docs/a.md"]), "checks.json": green });
  const r = harness(dir, ["review", "7", "--level", "medium", "--reason", "touches the queue", "--author", "opus", "--reviewer", "halogen"]);
  assert.equal(r.status, 0, r.stderr);
  const comment = readFileSync(path.join(dir, "comment.md"), "utf8");
  assert.match(comment, /risk: medium \(floor low\)/);
  const calls = readFileSync(path.join(dir, "calls.log"), "utf8");
  assert.match(calls, new RegExp(`repos/o/r/statuses/${SHA}.*state=success.*context=harness/review`));
});

test("harness gate merges low or medium with CI green and a matching verify, and waits for high", () => {
  const passed = (level) => [{ id: 1, context: "harness/review", state: "success", description: `risk ${level}: reviewed` }];
  const dirLow = fakeGh({ "view.json": view(["docs/a.md"]), "checks.json": green, "statuses.json": passed("low") });
  const merge = harness(dirLow, ["gate", "7", "--json"]);
  assert.equal(merge.status, 0, merge.stderr);
  assert.equal(JSON.parse(merge.stdout).action, "merge");

  const dirHigh = fakeGh({ "view.json": view(["docs/a.md"]), "checks.json": green, "statuses.json": [{ context: "harness/review", state: "pending", description: "risk high: waits for the operator" }] });
  assert.equal(harness(dirHigh, ["gate", "7"]).status, 10);

  const dirNone = fakeGh({ "view.json": view(["docs/a.md"]), "checks.json": green, "statuses.json": [] });
  const none = harness(dirNone, ["gate", "7", "--json"]);
  assert.equal(none.status, 20);
  assert.match(JSON.parse(none.stdout).reason, /no harness\/review/);
});

test("harness gate ignores a harness/review status that failed or errored", () => {
  const dir = fakeGh({ "view.json": view(["docs/a.md"]), "checks.json": green, "statuses.json": [{ context: "harness/review", state: "failure", description: "risk low: reviewed" }] });
  const r = harness(dir, ["gate", "7", "--json"]);
  assert.equal(r.status, 20);
  assert.match(JSON.parse(r.stdout).reason, /no harness\/review/);
});

test("harness gate waits when the recorded verify does not match the head", () => {
  const stale = formatRecord({ sha: "f".repeat(40), exitCode: 0, output: "ok", command: "prek run" });
  const dir = fakeGh({ "view.json": view(["docs/a.md"], stale), "checks.json": green, "statuses.json": [{ context: "harness/review", state: "success", description: "risk medium: reviewed" }] });
  const r = harness(dir, ["gate", "7", "--json"]);
  assert.equal(r.status, 20);
  assert.match(JSON.parse(r.stdout).reason, /verify/);

  const below = fakeGh({ "view.json": view(["docs/a.md"], stale), "checks.json": green, "statuses.json": [{ context: "harness/review", state: "success", description: "risk low: reviewed" }] });
  const lowReview = harness(below, ["gate", "7", "--json"]);
  assert.equal(lowReview.status, 20);
  assert.match(JSON.parse(lowReview.stdout).reason, /below the floor/);
});
