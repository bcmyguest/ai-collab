// A plain OpenShell session's commits reach its host worktree branch when each turn ends, so the operator can land
// the branch by name; uncommitted work stays in the sandbox, and only a bundle of the new commits crosses (never the clone).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const OPENSHELL = fileURLToPath(new URL("./helpers/fake-openshell.mjs", import.meta.url));
chmodSync(OPENSHELL, 0o755);
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// A fake Claude whose OpenShell sessions run in the real Claude sandbox host over the fake openshell.
// "commit <file>" commits in the sandbox clone; "loose <file>" leaves an uncommitted file there.
function sandboxedClaude(env) {
  const sandbox = createClaudeSandbox({ env });
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["folder", "worktree", "openshell"] } });
  const open = adapter.open.bind(adapter);
  adapter.open = async (options, ctx) => {
    const handle = await open(options, ctx);
    if (options.place !== "openshell") return handle;
    const box = await sandbox.open({ project: options.project, cwd: options.cwd, home: env.HOME, log: ctx.log });
    const clone = path.join(path.dirname(env.FAKE_OPENSHELL_STATE), "sandboxes", box.name, box.workdir.replace(/^\/sandbox\//, ""));
    const send = handle.send.bind(handle);
    return {
      ...handle,
      clone,
      send(input) {
        const commit = /^commit (\S+)/.exec(input.text)?.[1];
        const loose = /^loose (\S+)/.exec(input.text)?.[1];
        if (commit) {
          writeFileSync(path.join(clone, commit), `${commit}\n`);
          git(clone, "add", commit);
          git(clone, "commit", "--quiet", "-m", `add ${commit}`);
        }
        if (loose) writeFileSync(path.join(clone, loose), `${loose}\n`);
        return send(input);
      },
      syncBack: (opts) => box.syncBack(ctx.log, opts),
      async close() { await handle.close(); await box.close(ctx.log); },
    };
  };
  return adapter;
}

async function lab(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(fileEnd, "ai-collab-turn-landing-");
  const root = path.join(home, "demo");
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "commit", "--quiet", "--allow-empty", "-m", "init");
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const claudeBin = path.join(home, "claude-bin");
  writeFileSync(claudeBin, "#!/bin/sh\n", { mode: 0o755 });
  const log = path.join(home, "openshell.log");
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_OPENSHELL_LOG: log, AI_COLLAB_CLAUDE_BIN: claudeBin,
    AI_COLLAB_URL: fake.url, AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "claude,operator,runner", AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  const runner = createRunner({ projects: [cfg], adapters: new Map([["claude", sandboxedClaude(env)]]), durable: openDurable(":memory:"), env, startGapMs: 0, watch: false, startTimeoutMs: 15000 });
  await runner.boot();
  t.after(() => runner.stop());
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  return { fake, cfg, runner, calls };
}

const idle = (runner, session) => until(() => runner.get(session).status === "idle", "idle");

test("a plain OpenShell session's commits land on its host worktree branch at the end of each turn", async (t) => {
  const { fake, cfg, runner, calls } = await lab(t);
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  const worktree = readOwned(cfg, session.split("#")[1]).cwd;
  await idle(runner, session);
  await until(() => existsSync(path.join(worktree, "one.txt")), "the first commit on the host worktree");
  const branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
  const landed = await until(() => fake.state.publishes.find((p) => p.message.includes("landed 1 commit from the sandbox")), "the landing note");
  assert.ok(landed.message.includes(`on branch ${branch}; open its PR with: ai-collab land request ${branch}`), landed.message);
  assert.equal(git(worktree, "log", "--format=%s", "-1"), "add one.txt");
  assert.equal(calls().filter((c) => c[1] === "download").every((c) => !c[3].endsWith("/work") && c[3].startsWith("/sandbox/out/")), true, "only the bundle directory came down, never the clone");
  await runner.send(session, { text: "commit two.txt" });
  await until(() => existsSync(path.join(worktree, "two.txt")), "the second commit on the host worktree");
  // The bundle lands its files before the commit completes: wait for the commit, not the file.
  await until(() => git(worktree, "log", "--format=%s", "-1") === "add two.txt", "the second commit to complete");
  assert.deepEqual(git(worktree, "log", "--format=%s", "-3").split("\n"), ["add two.txt", "add one.txt", "init"]);
});

test("uncommitted work stays in the sandbox and is not copied to the host worktree", async (t) => {
  const { cfg, runner } = await lab(t);
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "loose scratch.txt", place: "openshell", system: false });
  const worktree = readOwned(cfg, session.split("#")[1]).cwd;
  await idle(runner, session);
  await runner.send(session, { text: "commit real.txt" });
  await until(() => existsSync(path.join(worktree, "real.txt")), "the commit on the host worktree");
  await until(() => git(worktree, "status", "--porcelain") === "", "the landing commit to complete");
  assert.equal(existsSync(path.join(worktree, "scratch.txt")), false);
  assert.equal(git(worktree, "status", "--porcelain"), "");
});

test("a turn that cannot copy back says why once and the session carries on", async (t) => {
  const { fake, cfg, runner } = await lab(t);
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  const worktree = readOwned(cfg, session.split("#")[1]).cwd;
  await until(() => existsSync(path.join(worktree, "one.txt")), "the first commit");
  const stops = () => fake.state.publishes.filter((p) => p.message.includes('"event":"stop"')).length;
  const notices = () => fake.state.publishes.filter((p) => p.message.includes("not copied to the host worktree yet"));
  await until(() => stops() >= 1, "the first turn's end");
  // The host worktree moves on with a commit the sandbox lacks.
  git(worktree, "commit", "--quiet", "--allow-empty", "-m", "host work");
  await runner.send(session, { text: "commit two.txt" });
  await until(() => notices().length === 1, "the note");
  assert.match(notices()[0].message, /does not have the host's/);
  await runner.send(session, { text: "commit three.txt" });
  await until(() => stops() >= 3, "the third turn's end");
  assert.equal(existsSync(path.join(worktree, "two.txt")), false);
  assert.equal(notices().length, 1, "one note for the same reason");
  assert.equal(runner.get(session).status, "idle");
});
