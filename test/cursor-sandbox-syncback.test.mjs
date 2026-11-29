// The OpenShell image has no git and exec passes no env, so Cursor's syncBack must run the uploaded git, as Claude's does.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cursorAdapter, { sandboxName } from "../runner/adapters/cursor.mjs";
import { TOOLS } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CURSOR = path.join(HERE, "helpers", "fake-cursor-agent.mjs");
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(CURSOR, 0o755);
chmodSync(OPENSHELL, 0o755);
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();

test("Cursor syncBack checks the sandbox worktree with the uploaded git, then lands its commits", async () => {
  const home = tempDir({ after }, "ai-collab-cursor-syncback-");
  const root = path.join(home, "repo");
  const version = path.join(home, "cursor-agent", "versions", "2026.11.22-fake");
  for (const dir of [root, version]) mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  writeFileSync(path.join(root, "host.txt"), "host\n");
  git(root, "add", "host.txt");
  git(root, "commit", "--quiet", "-m", "init");
  writeFileSync(path.join(version, "cursor-agent"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(path.join(version, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home, AI_COLLAB_CURSOR_BIN: CURSOR, AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_CURSOR_TREE: version,
    FAKE_CURSOR_LOG: path.join(home, "cursor.log"), FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"),
    FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_SANDBOX_CURSOR_BIN: CURSOR,
  };
  const ctx = { emit() {}, log() {}, signal: new AbortController().signal };
  const handle = await cursorAdapter({ env }).open({
    project: "demo", cwd: root, place: "openshell", permissionMode: "full-access", permission: { force: true }, env,
  }, ctx);
  try {
    const inside = path.join(home, "sandboxes", sandboxName("demo"), "work", "repo");
    writeFileSync(path.join(inside, "work.txt"), "one\n");
    git(inside, "add", "work.txt");
    git(inside, "commit", "--quiet", "-m", "work inside");
    await handle.syncBack();
    const execs = readFileSync(env.FAKE_OPENSHELL_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((a) => a.includes("status") && a.includes("--porcelain"));
    assert.ok(execs.length > 0, "syncBack checked the sandbox worktree");
    for (const argv of execs) assert.ok(argv.includes(`${TOOLS}/bin/git`) && !argv.includes("git"), `bare git in ${argv.join(" ")}`);
    assert.ok(existsSync(path.join(root, "work.txt")), "the sandbox commit landed on the host worktree");
  } finally {
    await handle.close();
  }
});
