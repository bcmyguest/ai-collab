// The OpenShell image has no git and exec passes no env, so OpenCode's syncBack must run the uploaded git, as Claude's does.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import openCodeAdapter from "../runner/adapters/opencode.ts";
import { opencodeSandboxName, TOOLS } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell-forward.mjs");
const SERVE = path.join(HERE, "helpers", "fake-opencode-serve.mjs");
for (const file of [OPENSHELL, SERVE, path.join(HERE, "helpers", "fake-openshell.mjs")]) chmodSync(file, 0o755);

test("OpenCode syncBack checks the sandbox worktree with the uploaded git, then lands its commits", async () => {
  const home = tempDir({ after }, "ai-collab-opencode-syncback-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "host.txt"), "host\n");
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
  git(root, "init", "--quiet", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), "{}");
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_OPENCODE_BIN: SERVE,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  const ctx = { emit() {}, log() {}, signal: new AbortController().signal };
  const handle = await openCodeAdapter({ env }).open({ project: "demo", cwd: root, place: "openshell", permissionMode: "full-access", permission: { autoReply: ["*"] }, model: "halogen/halogen-qwen3.8-flash-next", env }, ctx);
  try {
    const inside = path.join(home, "sandboxes", opencodeSandboxName("demo"), "work", "repo");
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
