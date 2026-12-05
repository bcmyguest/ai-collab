// A spawned OpenShell child lands its sandbox commits on its own host worktree branch after each run, even when its
// parent works on main (no merge target) or the child made the branch inside the sandbox; a worktree: true child keeps
// its own branch and never merges into its parent's (docs/threads.md "One branch per thread").
import test from "node:test";
import assert from "node:assert/strict";
import { readOwned } from "../lib/sessions/registry.ts";
import { git, idle, lab, until } from "./helpers/sandbox-lab.mjs";

const spawnInput = (prompt, parent, extra = {}) => ({ project: "demo", harness: "claude", prompt, place: "folder", managed: true, parent, spawn: true, system: false, ...extra });

test("a spawned child of a parent on main lands commits from a branch it made in the sandbox on its host worktree branch", async (t) => {
  const { cfg, runner } = await lab(t);
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await runner.start(spawnInput("branch feat/rename\ncommit one.txt\ncommit two.txt", parent));
  const record = readOwned(cfg, session.split("#")[1]);
  assert.equal(record.place, "openshell");
  assert.equal(record.spawn.mergeInto, undefined, "a parent on main gives no merge target");
  const branch = git(record.cwd, "rev-parse", "--abbrev-ref", "HEAD");
  await idle(runner, session);
  await until(() => git(record.cwd, "log", "--format=%s", "-1") === "add two.txt", "the child's commits on its host worktree branch");
  assert.deepEqual(git(record.cwd, "log", "--format=%s", branch).split("\n"), ["add two.txt", "add one.txt", "init"]);
});

test("a worktree: true child keeps its own branch and never merges into its parent's thread branch", async (t) => {
  const { cfg, root, runner } = await lab(t, { threadBranch: "thread/x" });
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await runner.start(spawnInput("commit one.txt", parent, { place: "worktree", ownBranch: true }));
  const record = readOwned(cfg, session.split("#")[1]);
  assert.equal(record.place, "openshell");
  assert.equal(record.spawn.mergeInto, undefined);
  const branch = git(record.cwd, "rev-parse", "--abbrev-ref", "HEAD");
  assert.notEqual(branch, "thread/x");
  await idle(runner, session);
  await until(() => git(record.cwd, "log", "--format=%s", "-1") === "add one.txt", "the commit on the child's own branch");
  assert.deepEqual(git(root, "log", "--format=%s", "thread/x").split("\n"), ["thread work", "init"], "the parent's branch is untouched");
});

test("a child on its own branch cannot also name a merge target", async (t) => {
  const { runner } = await lab(t, { threadBranch: "thread/x" });
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  await assert.rejects(runner.start(spawnInput("x", parent, { place: "worktree", ownBranch: true, mergeInto: "thread/x" })), /no merge target/);
});
