import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { revertPlan } from "../tools/release-revert.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(root, "tools", "release-revert.mjs");
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
const git = (cwd, ...args) => execFileSync("git", [...ID, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** origin with v0.1.0, then fix b + feat c released as v0.2.0, then main moves on with d. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-revert-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const origin = path.join(dir, "origin.git");
  const work = path.join(dir, "work");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, work);
  git(work, "config", "user.name", "t");
  git(work, "config", "user.email", "t@example.com");
  const commit = (name, msg) => {
    fs.writeFileSync(path.join(work, name), name + "\n");
    git(work, "add", name);
    git(work, "commit", "-q", "-m", msg);
  };
  commit("a", "feat: a");
  commit("version-1", "chore(release): v0.1.0");
  git(work, "tag", "-a", "v0.1.0", "-m", "v0.1.0");
  commit("b", "fix: b");
  commit("c", "feat: c");
  commit("version-2", "chore(release): v0.2.0");
  git(work, "tag", "-a", "v0.2.0", "-m", "v0.2.0");
  commit("d", "docs: d");
  git(work, "push", "-q", "origin", "main", "--tags");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const ghLog = path.join(dir, "gh.log");
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${ghLog}'\n[ "$2" = create ] && echo https://github.com/o/r/pull/9\nexit 0\n`, { mode: 0o755 });
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: work, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  return { origin, work, ghLog, cli, gh: () => (fs.existsSync(ghLog) ? fs.readFileSync(ghLog, "utf8") : "") };
}

test("the plan reverts the release's commits since the previous tag, without the version-bump commit", (t) => {
  const { work } = fixture(t);
  const plan = revertPlan(work, "v0.2.0");
  assert.equal(plan.prev, "v0.1.0");
  assert.equal(plan.branch, "revert-v0.2.0");
  assert.equal(plan.title, "revert: v0.2.0 (post-release smoke failed)");
  assert.deepEqual(plan.commits.map((c) => c.subject), ["feat: c", "fix: b"]);
});

test("--dry-run prints the revert path and pushes nothing", (t) => {
  const f = fixture(t);
  const before = git(f.origin, "for-each-ref", "--format=%(refname) %(objectname)");
  const r = f.cli("v0.2.0", "--dry-run");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /revert v0\.2\.0: 2 commit\(s\) after v0\.1\.0, newest first, onto origin\/main/);
  assert.match(r.stdout, /feat: c\n.*fix: b/);
  assert.match(r.stdout, /git push --force origin HEAD:refs\/heads\/revert-v0\.2\.0/);
  assert.match(r.stdout, /gh pr create --base main --head revert-v0\.2\.0/);
  assert.equal(git(f.origin, "for-each-ref", "--format=%(refname) %(objectname)"), before);
  assert.equal(f.gh(), "");
});

test("a failed smoke opens a revert PR from revert-<tag> onto main and never pushes main", (t) => {
  const f = fixture(t);
  const main = git(f.origin, "rev-parse", "main");
  const r = f.cli("v0.2.0");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(f.origin, "rev-parse", "main"), main);
  const tip = "refs/heads/revert-v0.2.0";
  assert.equal(git(f.origin, "rev-parse", `${tip}^`), main);
  assert.equal(git(f.origin, "log", "-1", "--format=%s", tip), "revert: v0.2.0 (post-release smoke failed)");
  assert.deepEqual(git(f.origin, "ls-tree", "--name-only", tip).split("\n"), ["a", "d", "version-1", "version-2"]);
  const calls = f.gh();
  assert.match(calls, /^pr list --head revert-v0\.2\.0 --base main --state open/m);
  assert.match(calls, /^pr create --base main --head revert-v0\.2\.0 --title revert: v0\.2\.0 \(post-release smoke failed\) --body The post-release smoke of v0\.2\.0 failed/m);
});

test("a tag with no earlier release tag is refused", (t) => {
  const f = fixture(t);
  const r = f.cli("v0.1.0");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no release tag before v0\.1\.0/);
});

test("release.yml smokes the published tag and opens the revert PR only when the smoke fails", () => {
  const yml = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  const job = (name) => yml.split(/\n(?= {2}[a-z-]+:\n)/).find((block) => block.startsWith(`  ${name}:\n`)) ?? "";
  const smoke = job("smoke");
  const rollback = job("rollback");
  assert.match(smoke, /needs: \[gate, npm\]/);
  assert.match(smoke, /npm install -g "@temmo\/cli@\$v"/);
  assert.match(smoke, /temmo help/);
  assert.match(rollback, /needs: \[gate, smoke\]/);
  assert.match(rollback, /if: \$\{\{ failure\(\) && needs\.smoke\.result == 'failure' \}\}/);
  assert.match(rollback, /node tools\/release-revert\.mjs "\$TAG"/);
  assert.doesNotMatch(rollback, /git push/);
  for (const name of fs.readdirSync(path.join(root, ".github/workflows"))) {
    const text = fs.readFileSync(path.join(root, ".github/workflows", name), "utf8");
    for (const [, ref] of text.matchAll(/uses: [^@\s]+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, `${name}: ${ref}`);
  }
});
