// The shared session sandbox does not keep per-session worktree copies (66 copies filled a 141 GB sandbox), and a login
// copy that came out empty or different fails the open instead of every Claude child's first turn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { ensureSandbox, harnessSandboxName } from "../lib/sandbox.ts";
import { findExecutable } from "../lib/sessions/scope.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);
const NAME = harnessSandboxName("claude", "demo");
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
const LOGIN = '{"claude":"never-print-me"}\n';

// Wraps the fake openshell: while FAKE_EMPTY_LOGINS is above 0, an upload of .credentials.json lands as a 0-byte file,
// as an upload onto a full disk did.
const EMPTYING = `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const args = process.argv.slice(2);
const out = spawnSync(process.env.REAL_FAKE_OPENSHELL, args, { stdio: "inherit", env: process.env });
if (out.status === 0 && args[0] === "sandbox" && args[1] === "upload" && basename(args[3]) === ".credentials.json") {
  const left = existsSync(process.env.FAKE_EMPTY_LOGINS) ? Number(readFileSync(process.env.FAKE_EMPTY_LOGINS, "utf8")) : 0;
  if (left > 0) {
    writeFileSync(process.env.FAKE_EMPTY_LOGINS, String(left - 1));
    const box = join(dirname(process.env.FAKE_OPENSHELL_STATE), "sandboxes", args[2]);
    writeFileSync(join(box, args[4].replace(/^\\/sandbox\\/?/, ""), ".credentials.json"), "");
  }
}
process.exit(out.status ?? 1);
`;

function lab(t) {
  const home = tempDir(t, "temmo-sandbox-work-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();
  git(root, "init", "--quiet", "-b", "main");
  writeFileSync(path.join(root, "host.txt"), "host\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  const trees = {};
  for (const name of ["wt-a", "wt-b"]) {
    trees[name] = path.join(home, name);
    git(root, "worktree", "add", "--quiet", "-b", name, trees[name]);
  }
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(path.join(home, ".claude", ".credentials.json"), LOGIN, { mode: 0o600 });
  const claude = path.join(home, "claude-2.1.0");
  writeFileSync(claude, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const wrapper = path.join(home, "openshell-emptying.mjs");
  writeFileSync(wrapper, EMPTYING, { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_STATE_DIR: path.join(home, "state"),
    TEMMO_OPENSHELL_BIN: OPENSHELL, TEMMO_CLAUDE_BIN: claude, REAL_FAKE_OPENSHELL: OPENSHELL, FAKE_EMPTY_LOGINS: path.join(home, "empty-logins"),
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  const box = (...rest) => path.join(home, "sandboxes", NAME, ...rest);
  const sandboxes = () => (existsSync(env.FAKE_OPENSHELL_STATE) ? JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes.map((s) => s.name) : []);
  const calls = () => readFileSync(env.FAKE_OPENSHELL_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const loginUploads = () => calls().filter((c) => c[1] === "upload" && path.basename(c[3]) === ".credentials.json").length;
  const logs = [];
  const open = (sandbox, cwd) => sandbox.open({ project: "demo", cwd, home, log: (line) => logs.push(line) });
  return { home, root, trees, git, env, box, sandboxes, loginUploads, logs, open };
}

test("a closed session's landed copy leaves the shared sandbox; the other session's copy and the sandbox stay", async (t) => {
  const l = lab(t);
  const sandbox = createClaudeSandbox({ env: l.env });
  const a = await l.open(sandbox, l.trees["wt-a"]);
  const b = await l.open(sandbox, l.trees["wt-b"]);
  assert.ok(existsSync(l.box("work", "wt-a", ".git")) && existsSync(l.box("work", "wt-b", ".git")));
  writeFileSync(l.box("work", "wt-a", "made-inside.txt"), "inside\n");
  assert.equal(await a.close(() => {}), true);
  assert.ok(existsSync(path.join(l.trees["wt-a"], "made-inside.txt")), "the work landed on the host first");
  assert.equal(existsSync(l.box("work", "wt-a")), false, "the landed copy is gone");
  assert.ok(existsSync(l.box("work", "wt-b", ".git")), "another session's copy stays");
  assert.deepEqual(l.sandboxes(), [NAME]);
  await b.close(() => {});
  assert.deepEqual(l.sandboxes(), []);
});

test("a copy whose landing failed stays in the sandbox", async (t) => {
  const l = lab(t);
  const sandbox = createClaudeSandbox({ env: l.env });
  const a = await l.open(sandbox, l.trees["wt-a"]);
  const b = await l.open(sandbox, l.trees["wt-b"]);
  writeFileSync(l.box("work", "wt-a", "inside.txt"), "x\n");
  writeFileSync(path.join(l.trees["wt-a"], "host-only.txt"), "y\n");
  l.git(l.trees["wt-a"], "add", "host-only.txt");
  l.git(l.trees["wt-a"], "commit", "--quiet", "-m", "host moved");
  const logs = [];
  assert.equal(await a.close((line) => logs.push(line)), false);
  assert.ok(existsSync(l.box("work", "wt-a", "inside.txt")), "the unlanded work is kept");
  assert.ok(logs.some((line) => /could not fast-forward/.test(line)));
  // The host download is kept in the state dir, not tmp: the sandbox (and its copy) goes with the last claim.
  const kept = logs.join("\n").match(/the sandbox work is kept in (\S+):/)?.[1];
  assert.ok(kept?.startsWith(path.join(l.env.TEMMO_STATE_DIR, "sandbox-back") + path.sep), logs.join("\n"));
  assert.ok(existsSync(path.join(kept, "inside.txt")));
  await b.close(() => {});
});

test("a runner start sweeps unclaimed copies that are clean and known to the host, and keeps the rest", async (t) => {
  const l = lab(t);
  await ensureSandbox({ openshell: OPENSHELL, env: l.env, name: NAME });
  // The sandbox's git: the real one, at the path the uploaded toolchain has.
  mkdirSync(l.box("tools", "git-core"), { recursive: true });
  execFileSync("ln", ["-s", findExecutable("git", process.env.PATH), l.box("tools", "git-core", "git")]);
  const clone = (name) => {
    execFileSync("git", ["clone", "--quiet", "--no-hardlinks", l.root, l.box("work", name)], { stdio: "ignore" });
    return l.box("work", name);
  };
  clone("orphan-clean");
  writeFileSync(path.join(clone("orphan-dirty"), "host.txt"), "edited\n");
  const ahead = clone("orphan-ahead");
  writeFileSync(path.join(ahead, "new.txt"), "n\n");
  l.git(ahead, "add", "new.txt");
  l.git(ahead, "commit", "--quiet", "-m", "never landed");
  clone("live");
  mkdirSync(l.box("work", "plain-folder"), { recursive: true });
  mkdirSync(l.box("work", ".fetched", "orphan-clean"), { recursive: true });
  const sandbox = createClaudeSandbox({ env: l.env });
  sandbox.restore({ place: "openshell", status: "idle", address: "claude#live", project: "demo", cwd: path.join(l.home, "live") });
  const logs = [];
  await sandbox.reapplyPolicy(["demo"], (line) => logs.push(line));
  const left = ["orphan-clean", "orphan-dirty", "orphan-ahead", "live", "plain-folder"].filter((name) => existsSync(l.box("work", name)));
  assert.deepEqual(left, ["orphan-dirty", "orphan-ahead", "live", "plain-folder"]);
  assert.equal(existsSync(l.box("work", ".fetched", "orphan-clean")), false);
  assert.ok(logs.some((line) => /kept \/sandbox\/work\/orphan-dirty .*uncommitted/.test(line)));
  assert.ok(logs.some((line) => /kept \/sandbox\/work\/orphan-ahead .*is not in/.test(line)));
  assert.ok(logs.some((line) => /swept .*removed 1, kept 3/.test(line)), logs.join("\n"));
});

test("the sweep keeps a copy holding only an untracked new file and deletes one holding only ignored files", async (t) => {
  const l = lab(t);
  await ensureSandbox({ openshell: OPENSHELL, env: l.env, name: NAME });
  mkdirSync(l.box("tools", "git-core"), { recursive: true });
  execFileSync("ln", ["-s", findExecutable("git", process.env.PATH), l.box("tools", "git-core", "git")]);
  const clone = (name) => {
    execFileSync("git", ["clone", "--quiet", "--no-hardlinks", l.root, l.box("work", name)], { stdio: "ignore" });
    return l.box("work", name);
  };
  // A crashed session's new file, never added: git status --porcelain lists it as ??.
  writeFileSync(path.join(clone("orphan-untracked-only"), "notes.md"), "unsaved work\n");
  // Ignored build output is rebuildable and does not keep a copy.
  const ignored = clone("orphan-ignored-only");
  mkdirSync(path.join(ignored, ".git", "info"), { recursive: true });
  writeFileSync(path.join(ignored, ".git", "info", "exclude"), "build/\n");
  mkdirSync(path.join(ignored, "build"));
  writeFileSync(path.join(ignored, "build", "out.bin"), "x\n");
  const sandbox = createClaudeSandbox({ env: l.env });
  const logs = [];
  await sandbox.reapplyPolicy(["demo"], (line) => logs.push(line));
  assert.ok(existsSync(l.box("work", "orphan-untracked-only", "notes.md")), "the untracked file is kept");
  assert.equal(existsSync(l.box("work", "orphan-ignored-only")), false, "ignored files alone do not keep a copy");
  assert.ok(logs.some((line) => /kept \/sandbox\/work\/orphan-untracked-only .*uncommitted/.test(line)), logs.join("\n"));
});

test("an empty login copy is retried once, then fails the open without the secret", async (t) => {
  const l = lab(t);
  const env = { ...l.env, TEMMO_OPENSHELL_BIN: path.join(l.home, "openshell-emptying.mjs") };
  writeFileSync(env.FAKE_EMPTY_LOGINS, "1");
  const once = createClaudeSandbox({ env });
  const a = await l.open(once, l.trees["wt-a"]);
  assert.equal(readFileSync(l.box("home", ".claude", ".credentials.json"), "utf8"), LOGIN);
  assert.equal(l.loginUploads(), 2);
  await a.close(() => {});

  writeFileSync(env.FAKE_EMPTY_LOGINS, "5");
  const always = createClaudeSandbox({ env });
  const failed = await l.open(always, l.trees["wt-b"]).then(() => null, (error) => error);
  assert.match(failed?.message ?? "", /could not copy the claude login into .* after 2 tries: .*empty or missing/);
  assert.doesNotMatch(failed.message, /never-print-me/);
  assert.doesNotMatch(l.logs.join("\n"), /never-print-me/);
});

test("an open re-copies the login after a host /login or when the sandbox copy went empty, and not otherwise", async (t) => {
  const l = lab(t);
  const sandbox = createClaudeSandbox({ env: l.env });
  const a = await l.open(sandbox, l.trees["wt-a"]);
  assert.equal(l.loginUploads(), 1);
  const b = await l.open(sandbox, l.trees["wt-b"]);
  assert.equal(l.loginUploads(), 1, "an unchanged login is not copied again");
  await b.close(() => {});
  writeFileSync(path.join(l.home, ".claude", ".credentials.json"), '{"claude":"after-login"}\n');
  const c = await l.open(sandbox, l.trees["wt-b"]);
  assert.equal(l.loginUploads(), 2);
  assert.equal(readFileSync(l.box("home", ".claude", ".credentials.json"), "utf8"), '{"claude":"after-login"}\n');
  await c.close(() => {});
  writeFileSync(l.box("home", ".claude", ".credentials.json"), "");
  const d = await l.open(sandbox, l.trees["wt-b"]);
  assert.equal(l.loginUploads(), 3);
  assert.equal(readFileSync(l.box("home", ".claude", ".credentials.json"), "utf8"), '{"claude":"after-login"}\n');
  await d.close(() => {});
  await a.close(() => {});
});
