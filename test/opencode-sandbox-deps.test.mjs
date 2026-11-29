// An OpenCode session sandbox gets the worktree's node_modules linked, as Claude's and Codex's do (survey note A).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import openCodeAdapter from "../runner/adapters/opencode.ts";
import { opencodeSandboxName } from "../lib/sandbox.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FORWARD = path.join(HERE, "helpers", "fake-openshell-forward.mjs");
const SERVE = path.join(HERE, "helpers", "fake-opencode-serve.mjs");
for (const file of [FORWARD, SERVE, path.join(HERE, "helpers", "fake-openshell.mjs")]) chmodSync(file, 0o755);
const BOX = opencodeSandboxName("demo");

// A git worktree with a package-lock.json and a node_modules, and the fakes' env.
function lab() {
  const home = tempDir(fileEnd, "ai-collab-opencode-deps-");
  const root = path.join(home, "repo");
  mkdirSync(path.join(root, "node_modules", "dep"), { recursive: true });
  writeFileSync(path.join(root, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
  writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
  writeFileSync(path.join(root, "package-lock.json"), '{"lockfileVersion":3}\n');
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), "{}");
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), AI_COLLAB_OPENSHELL_BIN: FORWARD, AI_COLLAB_OPENCODE_BIN: SERVE,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  return { home, root, env };
}

const inBox = (t, ...rest) => path.join(t.home, "sandboxes", BOX, ...rest);

test("an OpenCode session sandbox gets the worktree's node_modules linked", async () => {
  const t = lab();
  const adapter = openCodeAdapter({ env: t.env });
  const handle = await adapter.open(
    { project: "demo", cwd: t.root, place: "openshell", permissionMode: "full-access", permission: { autoReply: ["*"] }, model: "halogen/x", env: t.env },
    { emit: () => {}, log: () => {}, signal: new AbortController().signal },
  );
  try {
    const workdir = inBox(t, "work", "repo");
    assert.equal(readFileSync(path.join(workdir, "node_modules", "dep", "index.js"), "utf8"), "module.exports = 1;\n");
    assert.match(readlinkSync(path.join(workdir, "node_modules")), /deps\/[0-9a-f]{16}\/node_modules$/);
    // The linked node_modules leaves the clone clean, so landing commits nothing for it.
    assert.equal(execFileSync(inBox(t, "tools", "bin", "git"), ["-C", workdir, "status", "--porcelain"], { encoding: "utf8" }), "");
  } finally {
    await handle.close();
    await adapter.shutdown();
  }
});
