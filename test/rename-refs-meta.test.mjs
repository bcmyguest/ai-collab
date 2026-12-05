// Builder worktrees, archive refs and AG-UI metadata moved from ai-collab names to temmo ones (docs/rename.md):
// each reader takes the old name while only it exists, and the new name when both do.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { EventType } from "@ag-ui/core";
import { builderPaths } from "../lib/builder/state.ts";
import { ourMetadata, worktreePath } from "../lib/names.ts";
import { pruneRepo } from "../lib/prune.ts";
import { activityFor } from "../runner/publish.ts";
import { eventProblem } from "../runner/contract.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("worktreePath is temmo-wt-<id>, ai-collab-wt-<id> while only that exists, and temmo-wt-<id> when both do", () => {
  const dir = tempDir({ after }, "temmo-wt-names-");
  assert.equal(worktreePath(dir, "x"), path.join(dir, "temmo-wt-x"));
  mkdirSync(path.join(dir, "ai-collab-wt-x"));
  assert.equal(worktreePath(dir, "x"), path.join(dir, "ai-collab-wt-x"));
  assert.equal(builderPaths("x", { HOME: dir, TEMMO_STATE_DIR: dir, TEMMO_BUILDER_WORKTREES: dir }).worktree, path.join(dir, "ai-collab-wt-x"));
  mkdirSync(path.join(dir, "temmo-wt-x"));
  assert.equal(worktreePath(dir, "x"), path.join(dir, "temmo-wt-x"));
  assert.equal(builderPaths("new", { HOME: dir, TEMMO_STATE_DIR: dir, TEMMO_BUILDER_WORKTREES: dir }).worktree, path.join(dir, "temmo-wt-new"));
});

test("ourMetadata reads metadata.temmo, falls back to metadata.aiCollab, and prefers temmo when both are set", () => {
  assert.deepEqual(ourMetadata({ aiCollab: { runId: "old" } }), { runId: "old" });
  assert.deepEqual(ourMetadata({ temmo: { runId: "new" }, aiCollab: { runId: "old" } }), { runId: "new" });
  assert.equal(ourMetadata(undefined), undefined);
});

test("an event recorded before the rename, with metadata.aiCollab, still validates and publishes its fields", () => {
  const old = { type: EventType.TOOL_CALL_RESULT, toolCallId: "c1", messageId: "c1:result", role: "tool", content: "boom", metadata: { aiCollab: { toolCallName: "Bash", failed: true } } };
  assert.equal(eventProblem(old), null);
  const fresh = { ...old, metadata: { temmo: { toolCallName: "Bash", failed: true } } };
  assert.deepEqual(activityFor(old), activityFor(fresh));
  const compact = (metadata) => activityFor({ type: EventType.STEP_FINISHED, stepName: "compact", metadata });
  const fields = { compaction: { trigger: "auto", phase: "finished", tokensBefore: 10, tokensAfter: 2 } };
  assert.deepEqual(compact({ aiCollab: fields }), compact({ temmo: fields }));
  assert.deepEqual(compact({ temmo: fields, aiCollab: { compaction: { phase: "failed" } } }), compact({ temmo: fields }));
});

const OLD_ISO = "2026-01-01T00:00:00Z";
const OLD = Date.parse(OLD_ISO) / 1000;
const gitEnv = (extra = {}) => {
  const env = { ...process.env, ...extra, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[key];
  return env;
};
const git = (cwd, args, extra) => execFileSync("git", ["-C", cwd, ...args], { env: gitEnv(extra), encoding: "utf8" }).trim();
const hasRef = (repo, ref) => { try { git(repo, ["rev-parse", "--verify", "--quiet", ref]); return true; } catch { return false; } };

function age(target) {
  for (const name of readdirSync(target)) {
    if (name === ".git") continue;
    const full = path.join(target, name);
    if (lstatSync(full).isDirectory()) age(full);
    utimesSync(full, OLD, OLD);
  }
  utimesSync(target, OLD, OLD);
}
const worktreeSkips = (summary) => summary.skipped.filter((item) => item.kind === "worktree" && item.reason !== "main worktree");

// A repo with one aged, detached worktree whose directory is gone, so prune archives its HEAD and prunes it.
function detachedScene(t) {
  const home = tempDir({ after }, "temmo-prune-rename-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const systemctl = path.join(home, "fake-systemctl");
  writeFileSync(systemctl, "#!/bin/sh\necho inactive\n");
  chmodSync(systemctl, 0o755);
  mkdirSync(path.join(home, "units"));
  const env = { ...gitEnv(), HOME: home, TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_SYSTEMCTL_BIN: systemctl, FAKE_UNITS: path.join(home, "units") };
  const repo = path.join(home, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  writeFileSync(path.join(repo, "notes.md"), "# notes\n");
  git(repo, ["add", "notes.md"]);
  git(repo, ["commit", "-q", "-m", "init"], { GIT_AUTHOR_DATE: OLD_ISO, GIT_COMMITTER_DATE: OLD_ISO });
  const wt = path.join(home, "wt", "gone");
  mkdirSync(path.dirname(wt));
  git(repo, ["worktree", "add", "-q", "--detach", wt, "main"]);
  writeFileSync(path.join(wt, "gone.txt"), "gone\n");
  git(wt, ["add", "gone.txt"]);
  git(wt, ["commit", "-q", "-m", "gone"], { GIT_AUTHOR_DATE: OLD_ISO, GIT_COMMITTER_DATE: OLD_ISO });
  const sha = git(wt, ["rev-parse", "HEAD"]);
  age(wt);
  const admin = path.join(repo, ".git", "worktrees", "gone");
  const log = path.join(admin, "logs", "HEAD");
  writeFileSync(log, readFileSync(log, "utf8").replace(/\d{10} [+-]\d{4}/g, `${OLD} +0000`));
  for (const file of ["index", "HEAD", "gitdir", "logs/HEAD"]) if (existsSync(path.join(admin, file))) utimesSync(path.join(admin, file), OLD, OLD);
  renameSync(wt, `${wt}.moved`);
  return { env, repo, sha, main: git(repo, ["rev-parse", "main"]) };
}
const prune = (s) => pruneRepo({ env: s.env, root: s.repo, olderThanMs: 7 * 86_400_000, apply: true, now: Date.parse("2026-11-25T00:00:00Z"), cwds: [] });

test("prune writes new archives under refs/temmo/archive", async (t) => {
  const s = detachedScene(t);
  await prune(s);
  assert.equal(git(s.repo, ["rev-parse", "refs/temmo/archive/wt-gone"]), s.sha);
  assert.equal(hasRef(s.repo, "refs/ai-collab/archive/wt-gone"), false);
});

test("an archive under the old refs/ai-collab/archive counts: prune writes no second copy, and keeps a worktree it would contradict", async (t) => {
  const s = detachedScene(t);
  git(s.repo, ["update-ref", "refs/ai-collab/archive/wt-gone", s.sha]);
  const summary = await prune(s);
  assert.deepEqual(worktreeSkips(summary), []);
  assert.equal(hasRef(s.repo, "refs/temmo/archive/wt-gone"), false, "the old archive already holds this HEAD");
  const other = detachedScene(t);
  git(other.repo, ["update-ref", "refs/ai-collab/archive/wt-gone", other.main]);
  const kept = await prune(other);
  assert.match(worktreeSkips(kept)[0]?.reason ?? "", /archive ref points elsewhere/);
});

test("when both archive namespaces hold the ref, the refs/temmo one decides", async (t) => {
  const s = detachedScene(t);
  git(s.repo, ["update-ref", "refs/temmo/archive/wt-gone", s.sha]);
  git(s.repo, ["update-ref", "refs/ai-collab/archive/wt-gone", s.main]);
  const summary = await prune(s);
  assert.deepEqual(worktreeSkips(summary), []);
});
