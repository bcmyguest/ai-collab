import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path, { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { isAllowedIgnored, parsePruneArgs, pruneRepo, worktreeDecision } from "../lib/prune.ts";
import { gitRunner, listWorktrees } from "../lib/sessions/git-refs.ts";
import { tempDir } from "./helpers/tmp.mjs";

const CLI = fileURLToPath(new URL("../scripts/ai-collab.mjs", import.meta.url));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function gitEnv(extra = {}) {
  const env = { ...process.env, ...extra, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[key];
  return env;
}

function git(cwd, args, extra) {
  return execFileSync("git", ["-C", cwd, ...args], { env: gitEnv(extra), encoding: "utf8" }).trim();
}

function commit(cwd, file, text = `${file}\n`, extra) {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), text);
  git(cwd, ["add", file]);
  git(cwd, ["commit", "-q", "-m", file], extra);
  return git(cwd, ["rev-parse", "HEAD"]);
}

// Moves origin's main to the repo's main; a fetch into the bare repo skips the user's push options.
function publish(repo) {
  git(path.join(path.dirname(repo), "origin.git"), ["fetch", "-q", repo, "+main:main"]);
}

// A repo with a bare origin, a fake gh on PATH that prints $FAKE_GH_JSON, and common excludes for build output and .env.
function scene(t, { origin = true } = {}) {
  const home = tempDir({ after }, "ai-collab-prune-merged-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nprintf '%s' \"${FAKE_GH_JSON:-[]}\"\n");
  chmodSync(path.join(bin, "gh"), 0o755);
  const env = { ...gitEnv(), HOME: home, AI_COLLAB_STATE_DIR: path.join(home, "state"), PATH: `${bin}${delimiter}${process.env.PATH}` };
  const repo = path.join(home, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  commit(repo, "notes.md");
  mkdirSync(path.join(repo, ".git", "info"), { recursive: true });
  appendFileSync(path.join(repo, ".git", "info", "exclude"), "target/\n.env\nnode_modules/\n.next*/\ndist/\nnext-env.d.ts\nAGENTS.local.md\n");
  if (origin) {
    git(home, ["init", "-q", "--bare", "-b", "main", "origin.git"]);
    git(repo, ["remote", "add", "origin", path.join(home, "origin.git")]);
    publish(repo);
  }
  return { home, env, repo, wt: path.join(home, "wt") };
}

function addWorktree(s, name) {
  mkdirSync(s.wt, { recursive: true });
  const p = path.join(s.wt, name);
  git(s.repo, ["worktree", "add", "-q", "-b", name, p, "main"]);
  return p;
}

// Outcome per worktree name: "remove" or the keep reason.
function outcomes(summary) {
  const out = {};
  for (const w of summary.worktrees) if (w.action === "remove") out[path.basename(w.path)] = "remove";
  for (const s of summary.skipped) if (s.kind === "worktree") out[path.basename(s.key)] = s.reason;
  return out;
}

// Two hours from now: merged worktrees are past a 1h cutoff, unmerged ones are inside 24h.
function soon(s, extra = {}) {
  return { env: s.env, root: s.repo, olderThanMs: DAY, mergedOlderThanMs: HOUR, now: Date.now() + 2 * HOUR, cwds: [], ...extra };
}

test("parsePruneArgs takes a merged cutoff of at least 30m and repeatable --repo", () => {
  const flags = parsePruneArgs([]);
  assert.equal(flags.mergedOlderThan, "1h");
  assert.equal(flags.mergedOlderThanMs, HOUR);
  assert.deepEqual(flags.repos, []);
  assert.equal(parsePruneArgs(["--merged-older-than", "29m"]), null);
  assert.equal(parsePruneArgs(["--merged-older-than", "30m"]).mergedOlderThanMs, 30 * 60_000);
  assert.equal(parsePruneArgs(["--merged-older-than", "x"]), null);
  assert.deepEqual(parsePruneArgs(["--repo", "/a", "--repo", "/b"]).repos, ["/a", "/b"]);
});

test("isAllowedIgnored allows node_modules and .next* anywhere and target/ only in a Cargo worktree", () => {
  assert.equal(isAllowedIgnored("web/node_modules/"), true);
  assert.equal(isAllowedIgnored("a/b/node_modules"), true);
  assert.equal(isAllowedIgnored("web/.next-build/"), true);
  assert.equal(isAllowedIgnored(".next/"), true);
  assert.equal(isAllowedIgnored("target/"), false);
  assert.equal(isAllowedIgnored("target/", { cargo: true }), true);
  assert.equal(isAllowedIgnored("crates/x/target/", { cargo: true }), false);
  assert.equal(isAllowedIgnored(".env", { cargo: true }), false);
  assert.equal(isAllowedIgnored("AGENTS.local.md"), false);
});

test("isAllowedIgnored allows dist at any depth", () => {
  assert.equal(isAllowedIgnored("dist/"), true);
  assert.equal(isAllowedIgnored("packages/x/dist/"), true);
  assert.equal(isAllowedIgnored("distro/"), false);
});

test("isAllowedIgnored allows web/next-env.d.ts at that exact path only", () => {
  assert.equal(isAllowedIgnored("web/next-env.d.ts"), true);
  assert.equal(isAllowedIgnored("next-env.d.ts"), false);
  assert.equal(isAllowedIgnored("app/web/next-env.d.ts"), false);
});

test("worktreeDecision archives reflog tips and uses the merged cutoff only for merged worktrees", () => {
  const base = { main: false, protected: false, locked: false, prunable: false, detached: false, head: "h", path: "/w", dirty: 0, error: "",
    lastActivityMs: 100, inUse: false, archiveRef: "refs/ai-collab/archive/wt-w", archiveSha: null, reflogOnly: [] };
  assert.deepEqual(worktreeDecision({ ...base, reflogOnly: ["a", "b"] }, 200).reflog,
    [{ ref: "refs/ai-collab/archive/wt-w-reflog/a", sha: "a" }, { ref: "refs/ai-collab/archive/wt-w-reflog/b", sha: "b" }]);
  assert.equal(worktreeDecision(base, 50, 200).reason, "newer than cutoff");
  assert.equal(worktreeDecision({ ...base, merged: true }, 50, 200).reason, "merged");
  assert.equal(worktreeDecision({ ...base, merged: true }, 50, 80).reason, "merged, newer than merged cutoff");
  assert.equal(worktreeDecision({ ...base, merged: true, dirty: 1 }, 50, 200).action, "keep");
});

test("amended commits held only by the HEAD reflog are archived, then the worktree is removed", async (t) => {
  const s = scene(t, { origin: false });
  const p = addWorktree(s, "am");
  const first = commit(p, "a.txt", "one\n");
  writeFileSync(path.join(p, "a.txt"), "two\n");
  git(p, ["commit", "-q", "-a", "--amend", "-m", "two"]);
  const second = git(p, ["rev-parse", "HEAD"]);
  writeFileSync(path.join(p, "a.txt"), "three\n");
  git(p, ["commit", "-q", "-a", "--amend", "-m", "three"]);
  const dry = await pruneRepo(soon(s, { now: Date.now() + 2 * DAY, apply: false }));
  assert.equal(outcomes(dry).am, "remove");
  assert.deepEqual(dry.archives.map((a) => a.sha).sort(), [first, second].sort());
  assert.ok(existsSync(p));
  const summary = await pruneRepo(soon(s, { now: Date.now() + 2 * DAY, apply: true }));
  assert.equal(outcomes(summary).am, "remove", JSON.stringify(summary.skipped));
  assert.ok(!existsSync(p));
  for (const sha of [first, second]) assert.equal(git(s.repo, ["rev-parse", `refs/ai-collab/archive/wt-am-reflog/${sha}`]), sha);
  assert.ok(git(s.repo, ["rev-parse", "--verify", "am"]));
});

test("rebuildable ignored output goes with the worktree; other ignored files keep it", async (t) => {
  const s = scene(t, { origin: false });
  const rs = addWorktree(s, "rs");
  commit(rs, "Cargo.toml", "[package]\nname = \"x\"\n");
  mkdirSync(path.join(rs, "target", "debug"), { recursive: true });
  writeFileSync(path.join(rs, "target", "debug", "big.bin"), Buffer.alloc(4096, 1));
  const plain = addWorktree(s, "plain");
  mkdirSync(path.join(plain, "target"));
  writeFileSync(path.join(plain, "target", "out"), "x\n");
  const web = addWorktree(s, "web");
  mkdirSync(path.join(web, "web", "node_modules", "pkg"), { recursive: true });
  writeFileSync(path.join(web, "web", "node_modules", "pkg", "index.js"), "x\n");
  mkdirSync(path.join(web, "web", ".next-build"), { recursive: true });
  writeFileSync(path.join(web, "web", ".next-build", "page.js"), "x\n");
  const secret = addWorktree(s, "secret");
  writeFileSync(path.join(secret, ".env"), "TOKEN=1\n");
  const gen = addWorktree(s, "gen");
  mkdirSync(path.join(gen, "web"));
  writeFileSync(path.join(gen, "web", "next-env.d.ts"), "/// <reference types=\"next\" />\n");
  const local = addWorktree(s, "local");
  writeFileSync(path.join(local, "AGENTS.local.md"), "private\n");
  const summary = await pruneRepo(soon(s, { now: Date.now() + 2 * DAY, apply: true }));
  const out = outcomes(summary);
  assert.equal(out.rs, "remove", JSON.stringify(summary.skipped));
  assert.equal(out.web, "remove");
  assert.equal(out.plain, "ignored outside allowlist: target/");
  assert.equal(out.secret, "ignored outside allowlist: .env");
  assert.equal(out.gen, "remove");
  assert.equal(out.local, "ignored outside allowlist: AGENTS.local.md");
  assert.ok(!existsSync(rs));
  assert.ok(!existsSync(web));
  assert.ok(existsSync(path.join(secret, ".env")));
  assert.ok(existsSync(path.join(plain, "target", "out")));
});

test("worktrees merged into origin go after the merged cutoff; unmerged ones wait for the full cutoff", async (t) => {
  const s = scene(t);
  const ff = addWorktree(s, "ff");
  commit(ff, "ff.txt");
  git(s.repo, ["merge", "-q", "--ff-only", "ff"]);
  const picked = addWorktree(s, "picked");
  const pickedSha = commit(picked, "picked.txt");
  git(s.repo, ["cherry-pick", pickedSha], { GIT_COMMITTER_DATE: "2026-02-02T00:00:00Z" });
  const squash = addWorktree(s, "squash");
  commit(squash, "s1.txt");
  const squashTip = commit(squash, "s2.txt");
  git(s.repo, ["merge", "-q", "--squash", "squash"]);
  git(s.repo, ["commit", "-q", "-m", "squash"]);
  const stale = addWorktree(s, "stale");
  commit(stale, "stale1.txt");
  const staleTip = commit(stale, "stale2.txt");
  git(s.repo, ["merge", "-q", "--squash", "stale"]);
  git(s.repo, ["commit", "-q", "-m", "stale squash"]);
  commit(stale, "after-merge.txt");
  const open = addWorktree(s, "open");
  commit(open, "open.txt");
  publish(s.repo);
  s.env.FAKE_GH_JSON = JSON.stringify([{ headRefName: "squash", headRefOid: squashTip }, { headRefName: "stale", headRefOid: staleTip }]);
  const summary = await pruneRepo(soon(s, { apply: true }));
  const out = outcomes(summary);
  assert.equal(out.ff, "remove", JSON.stringify(summary.skipped));
  assert.equal(out.picked, "remove");
  assert.equal(out.squash, "remove");
  assert.equal(out.stale, "newer than cutoff");
  assert.equal(out.open, "newer than cutoff");
  assert.equal(summary.mergedBase[s.repo], git(s.repo, ["rev-parse", "main"]));
  for (const name of ["ff", "picked", "squash"]) assert.ok(git(s.repo, ["rev-parse", "--verify", name]), `branch ${name} kept`);
  assert.ok(existsSync(path.join(s.wt, "open")));
});

test("a failed fetch falls back to the full cutoff", async (t) => {
  const s = scene(t);
  const ff = addWorktree(s, "ff");
  commit(ff, "ff.txt");
  git(s.repo, ["merge", "-q", "--ff-only", "ff"]);
  publish(s.repo);
  git(s.repo, ["remote", "set-url", "origin", path.join(s.home, "missing.git")]);
  const summary = await pruneRepo(soon(s, { apply: false }));
  assert.equal(outcomes(summary).ff, "newer than cutoff");
  assert.equal(summary.mergedBase[s.repo], null);
});

test("prune --repo handles a second repo's worktrees and leaves its own project alone", async (t) => {
  const s = scene(t, { origin: false });
  const other = scene(t);
  const done = addWorktree(other, "done");
  commit(done, "done.txt", "x\n", { GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" });
  git(other.repo, ["merge", "-q", "--ff-only", "done"]);
  publish(other.repo);
  mkdirSync(path.join(s.home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(s.home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ project: "fixture", root: s.repo }]));
  const run = spawnSync(process.execPath, [CLI, "prune", "--json", "--merged-older-than", "30m", "--repo", other.repo], { cwd: s.repo, env: { ...s.env, XDG_CONFIG_HOME: path.join(s.home, ".config") }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const summary = JSON.parse(run.stdout);
  assert.deepEqual(Object.keys(summary.mergedBase).sort(), [s.repo, other.repo].sort());
  const reasons = Object.fromEntries(summary.skipped.filter((x) => x.kind === "worktree").map((x) => [x.key, x.reason]));
  assert.deepEqual(reasons, { [s.repo]: "main worktree", [other.repo]: "main worktree", [done]: "merged, newer than merged cutoff" });
  assert.ok(existsSync(done));
});

test("the worktree picker's dirty check leaves each index untouched, so prune's idle clock keeps running", async (t) => {
  const s = scene(t, { origin: false });
  const p = addWorktree(s, "idle");
  const old = new Date("2026-01-01T00:00:00Z");
  for (const file of ["notes.md", ""]) utimesSync(path.join(p, file), old, old);
  const index = path.join(s.repo, ".git", "worktrees", "idle", "index");
  utimesSync(index, old, old);
  const { worktrees } = await listWorktrees(gitRunner("git", s.env), s.repo);
  assert.equal(worktrees[0].dirty, false);
  assert.equal(statSync(index).mtimeMs, old.getTime());
});
