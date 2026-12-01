import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setupNote, setupSteps, setupWorktree } from "../lib/worktree-setup.ts";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

function cursorFile(dir, config) {
  mkdirSync(path.join(dir, ".cursor"), { recursive: true });
  writeFileSync(path.join(dir, ".cursor", "worktrees.json"), JSON.stringify(config));
}

test("setup reads setup-worktree-unix over setup-worktree, and the worktree's file over the root's", (t) => {
  const root = tempDir(t, "ai-collab-wsetup-root-");
  const tree = tempDir(t, "ai-collab-wsetup-tree-");
  assert.equal(setupSteps(tree, root), null, "no file, no setup");
  cursorFile(root, { "setup-worktree": ["echo generic"], "setup-worktree-unix": ["echo unix"] });
  assert.deepEqual(setupSteps(tree, root).steps, [["sh", "-c", "echo unix"]]);
  cursorFile(tree, { "setup-worktree": "setup.sh" });
  assert.deepEqual(setupSteps(tree, root).steps, [[path.join(tree, ".cursor", "setup.sh")]], "a string is a script beside worktrees.json");
});

test("setup runs each command in the worktree with ROOT_WORKTREE_PATH, and stops at the first failure", async (t) => {
  const root = tempDir(t, "ai-collab-wsetup-root-");
  const tree = tempDir(t, "ai-collab-wsetup-tree-");
  cursorFile(root, { "setup-worktree": ["echo one >> log", "printf %s \"$ROOT_WORKTREE_PATH\" > root", "echo broke >&2; exit 3", "echo never >> log"] });
  const setup = await setupWorktree(tree, root);
  assert.equal(setup.ok, false);
  assert.match(setup.detail, /exit 3 exited 3:\nbroke/);
  assert.equal(readFileSync(path.join(tree, "log"), "utf8"), "one\n");
  assert.equal(readFileSync(path.join(tree, "root"), "utf8"), root);
  assert.match(setupNote(setup), /could not finish this worktree's setup/);
  assert.equal(setupNote({ ran: false }), "");
});

test("a setup past its deadline is killed with the tools it started", async (t) => {
  const root = tempDir(t, "ai-collab-wsetup-root-");
  const tree = tempDir(t, "ai-collab-wsetup-tree-");
  cursorFile(root, { "setup-worktree": ["(sleep 1; touch late) & sleep 5"] });
  const setup = await setupWorktree(tree, root, { timeoutMs: 300 });
  assert.equal(setup.ok, false);
  assert.match(setup.detail, /timed out after 300 ms/);
  await new Promise((resolve) => setTimeout(resolve, 1300));
  assert.equal(existsSync(path.join(tree, "late")), false, "the background child died with the step");
});

test("a runner worktree start runs the project's setup there and tells the session in its first prompt", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  let runner;
  t.after(() => runner?.stop());
  const home = tempDir(t, "ai-collab-wsetup-runner-");
  const root = path.join(home, "demo");
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { encoding: "utf8" });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  cursorFile(root, { "setup-worktree": ["printf ready > .setup-done"] });
  git("add", ".cursor");
  git("commit", "--quiet", "-m", "setup");
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_URL: fake.url, AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "opencode,operator,runner", AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const adapter = createFakeAdapter({ harness: "opencode" });
  runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([["opencode", adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 2000, now: () => 1_800_000_000_000 });
  await runner.boot();
  const made = await runner.start({ project: "demo", harness: "opencode", prompt: "go", system: false, place: "worktree" });
  assert.equal(made.status, "started", JSON.stringify(made));
  const [opened] = adapter.calls.filter((call) => call.op === "open");
  assert.equal(readFileSync(path.join(opened.options.cwd, ".setup-done"), "utf8"), "ready");
  for (let i = 0; i < 50 && !adapter.calls.some((call) => call.op === "send"); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  const [sent] = adapter.calls.filter((call) => call.op === "send");
  assert.match(sent.text, /ran this worktree's setup from \.cursor\/worktrees\.json: 1 step\(s\) ran/);
});

test("a script setup runs as named", async (t) => {
  const root = tempDir(t, "ai-collab-wsetup-root-");
  const tree = tempDir(t, "ai-collab-wsetup-tree-");
  cursorFile(root, { "setup-worktree-unix": "setup.sh" });
  writeFileSync(path.join(root, ".cursor", "setup.sh"), "#!/bin/sh\npwd > where\n");
  chmodSync(path.join(root, ".cursor", "setup.sh"), 0o755);
  const setup = await setupWorktree(tree, root);
  assert.equal(setup.ok, true, setup.detail);
  assert.equal(readFileSync(path.join(tree, "where"), "utf8").trim(), tree);
});
