// Every OpenShell agent sandbox gets the same common tools (lib/sandbox-tools.ts COMMON_TOOLS): one test per sandbox kind.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COMMON_TOOLS } from "../lib/sandbox-tools.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { prepareSandbox } from "../runner/adapters/cursor.mjs";
import openCodeAdapter from "../runner/adapters/opencode.ts";
import { stage as stageScheduled } from "../runner/sandbox-run.mjs";
import { stage as stageBuilder } from "../lib/builder/stage.ts";
import { builderPaths } from "../lib/builder/state.ts";
import { harnessSandboxName, opencodeSandboxName } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
const FORWARD = path.join(HERE, "helpers", "fake-openshell-forward.mjs");
const SERVE = path.join(HERE, "helpers", "fake-opencode-serve.mjs");
for (const file of [OPENSHELL, FORWARD, SERVE]) chmodSync(file, 0o755);

// A git repo, and fake host node (with npm beside it), git-core, oncebitten and claude.
function lab() {
  const home = tempDir({ after }, "ai-collab-common-tools-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "host.txt"), "host\n");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  const script = (file) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, "#!/bin/sh\n", { mode: 0o755 }); return file; };
  const node = script(path.join(home, "node", "bin", "node"));
  for (const cli of ["npm-cli.js", "npx-cli.js"]) script(path.join(home, "node", "lib", "node_modules", "npm", "bin", cli));
  script(path.join(home, "git-core", "git-helper"));
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), '{"provider":{}}\n');
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_OPENCODE_BIN: SERVE, AI_COLLAB_CLAUDE_BIN: script(path.join(home, "claude-2.1.0")),
    AI_COLLAB_BUILDER_NODE: node, AI_COLLAB_BUILDER_GIT_CORE: path.join(home, "git-core"), AI_COLLAB_BUILDER_ONCEBITTEN: script(path.join(home, "oncebitten")),
    AI_COLLAB_BUILDER_NODE_MODULES: "none",
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  return { home, root, env, head: git("rev-parse", "HEAD").trim() };
}

function assertCommon(bin, kind) {
  for (const tool of COMMON_TOOLS) assert.ok(existsSync(path.join(bin, tool)) || isLink(path.join(bin, tool)), `${kind}: tools/bin/${tool}`);
}

function isLink(file) {
  try { return Boolean(execFileSync("readlink", [file], { encoding: "utf8" }).trim()); } catch { return false; }
}

const boxBin = (t, box) => path.join(t.home, "sandboxes", box, "tools", "bin");

test("a Claude or Codex session sandbox has the common tools", async () => {
  const t = lab();
  await createClaudeSandbox({ env: t.env }).open({ project: "demo", cwd: t.root, home: t.home, log: () => {} });
  assertCommon(boxBin(t, harnessSandboxName("claude", "demo")), "claude");
});

test("a Cursor session sandbox has the common tools", async () => {
  const t = lab();
  await prepareSandbox({ openshell: OPENSHELL, env: t.env, sandbox: "cursor-box", cwd: t.root, home: t.home });
  assertCommon(boxBin(t, "cursor-box"), "cursor");
});

test("an OpenCode session sandbox has the common tools", async () => {
  const t = lab();
  const env = { ...t.env, AI_COLLAB_OPENSHELL_BIN: FORWARD };
  const handle = await openCodeAdapter({ env }).open({ project: "demo", cwd: t.root, place: "openshell", permissionMode: "full-access", permission: { autoReply: ["*"] }, model: "halogen/x", env },
    { emit: () => {}, log: () => {}, signal: new AbortController().signal });
  try {
    assertCommon(boxBin(t, opencodeSandboxName("demo")), "opencode");
  } finally {
    await handle.close?.();
  }
});

test("a scheduled run's staged tools have the common tools", async () => {
  const t = lab();
  const dir = path.join(t.home, "stage-run");
  mkdirSync(dir);
  const staged = await stageScheduled({ cwd: t.root, project: "demo", harness: "claude", dir, env: t.env, log: () => {} });
  assertCommon(path.join(staged.tools, "bin"), "scheduled run");
});

test("a builder's staged tools have the common tools", async () => {
  const t = lab();
  execFileSync("git", ["-C", t.root, "branch", "builder"]);
  const paths = builderPaths("common-tools", t.env);
  await stageBuilder({ root: t.root, worktree: t.root, branch: "builder", base: t.head, harness: "claude", project: "demo" }, paths, { env: t.env, log: () => {} });
  assertCommon(path.join(paths.stage, "tools", "bin"), "builder");
});
