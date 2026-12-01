// An OpenShell runner start may name an existing worktree (a tag posted in a thread names the thread's, docs/threads.md).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];

test("an OpenShell start naming a thread's worktree opens there with full access", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = mkdtempSync(path.join(os.tmpdir(), "ai-collab-runner-openshell-wt-"));
  const root = path.join(home, "demo");
  const bin = path.join(home, "bin");
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(path.join(bin, "openshell"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(bin, "openshell"), 0o755);
  const git = (...args) => execFileSync("git", ["-C", root, ...ID, ...args], { encoding: "utf8" });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git("commit", "--quiet", "--allow-empty", "-m", "one");
  const thread = path.join(root, ".claude", "worktrees", "wt-thread");
  git("worktree", "add", "--quiet", "-b", "feat/thread", thread);
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_OPENSHELL_BIN: path.join(bin, "openshell"),
    AI_COLLAB_URL: fake.url, AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "opencode,operator,runner", AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const adapter = createFakeAdapter({ harness: "opencode", capabilities: { places: ["folder", "worktree", "openshell"], permissionModes: ["supervised", "auto", "full-access"] } });
  const runner = createRunner({ projects: [loadConfig(env, { cwd: root })], adapters: new Map([["opencode", adapter]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 2000, now: () => 1_800_000_000_000 });
  await runner.boot();
  // runner.stop aborts the session workflow, and the workflow's end writes the owned record under home/state
  // when the abort lands — possibly after stop() resolves. Delete the home only once it stays gone.
  t.after(async () => {
    await runner.stop();
    for (let i = 0; i < 40 && existsSync(home); i++) {
      rmSync(home, { recursive: true, force: true, maxRetries: 3 });
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const made = await runner.start({ project: "demo", harness: "opencode", prompt: "go", system: false, place: "openshell", worktreePath: thread });
  assert.equal(made.status, "started", JSON.stringify(made));
  const [opened] = adapter.calls.filter((call) => call.op === "open");
  assert.equal(realpathSync(opened.options.cwd), realpathSync(thread), "the session runs on the thread's worktree, not a new one");
  assert.equal(runner.get(made.session).permissionMode, "full-access");
});
