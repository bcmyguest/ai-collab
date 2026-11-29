// The contract every OpenShell agent sandbox keeps, checked the same way for each kind: the common tools
// (lib/sandbox-tools.ts COMMON_TOOLS) with git's shared libraries; for sessions also a real clone the uploaded git
// reads, and work that lands on close; for every sandbox that publishes, defaults.json peers naming all four harnesses.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COMMON_TOOLS } from "../lib/sandbox-tools.ts";
import { sharedLibs, toolSources } from "../lib/builder.ts";
import { createClaudeSandbox, createCodexSandbox } from "../runner/adapters/cli-sandbox.ts";
import cursorAdapter, { sandboxName as cursorSandboxName } from "../runner/adapters/cursor.mjs";
import openCodeAdapter from "../runner/adapters/opencode.ts";
import { stage as stageScheduled } from "../runner/sandbox-run.mjs";
import { stage as stageBuilder } from "../lib/builder/stage.ts";
import { builderPaths } from "../lib/builder/state.ts";
import { harnessSandboxName, opencodeSandboxName } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const helper = (name) => path.join(HERE, "helpers", name);
const OPENSHELL = helper("fake-openshell.mjs");
const FORWARD = helper("fake-openshell-forward.mjs");
const SERVE = helper("fake-opencode-serve.mjs");
const CURSOR = helper("fake-cursor-agent.mjs");
for (const file of [OPENSHELL, FORWARD, SERVE, CURSOR]) chmodSync(file, 0o755);
const ID = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();
const quiet = { emit: () => {}, log: () => {}, signal: new AbortController().signal };

// A git repo, and fake host node (with npm beside it), git-core, oncebitten, claude, codex and cursor installs.
function lab() {
  const home = tempDir({ after }, "ai-collab-sandbox-contract-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  git(root, "config", "user.name", "t");
  git(root, "config", "user.email", "t@example.invalid");
  writeFileSync(path.join(root, "host.txt"), "host\n");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "init");
  const script = (file) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 }); return file; };
  const node = script(path.join(home, "node", "bin", "node"));
  for (const cli of ["npm-cli.js", "npx-cli.js"]) script(path.join(home, "node", "lib", "node_modules", "npm", "bin", cli));
  script(path.join(home, "git-core", "git-helper"));
  script(path.join(home, "codex-release", "bin", "codex"));
  const cursorTree = path.join(home, "cursor-agent", "versions", "2026.11.22-fake");
  for (const f of ["cursor-agent", "node"]) script(path.join(cursorTree, f));
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), '{"provider":{}}\n');
  // A host bus token, so a publishing sandbox stages its defaults.json (the cursor session checks it).
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, "bus-token"), "contract-token\n", { mode: 0o600 });
  writeFileSync(path.join(home, ".config", "ai-collab", "defaults.json"), JSON.stringify({ tokenFile: path.join(home, "bus-token") }));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_OPENCODE_BIN: SERVE, AI_COLLAB_CLAUDE_BIN: script(path.join(home, "claude-2.1.0")),
    AI_COLLAB_CODEX_TREE: path.join(home, "codex-release"), AI_COLLAB_CURSOR_BIN: CURSOR, AI_COLLAB_CURSOR_TREE: cursorTree, FAKE_SANDBOX_CURSOR_BIN: CURSOR,
    AI_COLLAB_BUILDER_NODE: node, AI_COLLAB_BUILDER_GIT_CORE: path.join(home, "git-core"), AI_COLLAB_BUILDER_ONCEBITTEN: script(path.join(home, "oncebitten")),
    AI_COLLAB_BUILDER_NODE_MODULES: "none", FAKE_CURSOR_LOG: path.join(home, "cursor.log"),
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  return { home, root, env, head: git(root, "rev-parse", "HEAD") };
}

function assertCommon(bin, kind) {
  for (const tool of COMMON_TOOLS) {
    const file = path.join(bin, tool);
    assert.ok(existsSync(file) || lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink(), `${kind}: tools/bin/${tool}`);
  }
}

// The staged toolchain carries git's own shared libraries next to node's, as lib/sandbox-tools.ts stages them.
async function assertGitLibs(libDir, kind, env) {
  const expected = await sharedLibs(toolSources({ root: "", harness: "" }, env).git, env);
  assert.ok(expected.length, `${kind}: the host git has shared libraries to stage`);
  for (const lib of expected) assert.ok(existsSync(path.join(libDir, path.basename(lib))), `${kind}: tools/lib/${path.basename(lib)}`);
}

// Every publishing sandbox lists all four harnesses in defaults.json peers.
function assertDefaultsPeers(file, kind) {
  assert.equal(JSON.parse(readFileSync(file, "utf8")).peers, "claude,codex,cursor,opencode", `${kind}: defaults.json peers`);
}

// Each session kind: open one session in the project sandbox, and a close that lands its work.
const SESSIONS = {
  claude: async (t) => {
    const s = await createClaudeSandbox({ env: t.env }).open({ project: "demo", cwd: t.root, home: t.home, log: () => {} });
    return { box: harnessSandboxName("claude", "demo"), close: () => s.close(() => {}) };
  },
  codex: async (t) => {
    const s = await createCodexSandbox({ env: t.env }).open({ project: "demo", cwd: t.root, home: t.home, log: () => {} });
    return { box: harnessSandboxName("codex", "demo"), close: () => s.close(() => {}) };
  },
  cursor: async (t) => {
    const h = await cursorAdapter({ env: t.env }).open({ project: "demo", cwd: t.root, place: "openshell", permissionMode: "full-access", permission: { force: true }, env: t.env }, quiet);
    return { box: cursorSandboxName("demo"), close: () => h.close() };
  },
  opencode: async (t) => {
    const env = { ...t.env, AI_COLLAB_OPENSHELL_BIN: FORWARD };
    const h = await openCodeAdapter({ env }).open({ project: "demo", cwd: t.root, place: "openshell", permissionMode: "full-access", permission: { autoReply: ["*"] }, model: "halogen/x", env }, quiet);
    return { box: opencodeSandboxName("demo"), close: () => h.close?.() };
  },
};

for (const [kind, open] of Object.entries(SESSIONS)) {
  test(`the ${kind} session sandbox has the common tools, a clone its git reads, and lands its work on close`, async () => {
    const t = lab();
    const session = await open(t);
    const inBox = (...rest) => path.join(t.home, "sandboxes", session.box, ...rest);
    const inside = inBox("work", "repo");
    let closed = false;
    try {
      assertCommon(inBox("tools", "bin"), kind);
      await assertGitLibs(inBox("tools", "lib"), kind, t.env);
      if (kind === "cursor") assertDefaultsPeers(inBox("home", ".config", "ai-collab", "defaults.json"), kind);
      assert.ok(existsSync(path.join(inside, ".git", "HEAD")), `${kind}: the worktree goes in as a clone with its own .git`);
      assert.equal(execFileSync(inBox("tools", "bin", "git"), ["-C", inside, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim(), "main", `${kind}: the uploaded git reads the clone`);
      writeFileSync(path.join(inside, "committed.txt"), "one\n");
      git(inside, "add", "committed.txt");
      git(inside, "commit", "--quiet", "-m", "work inside");
      writeFileSync(path.join(inside, "loose.txt"), "two\n");
      await session.close();
      closed = true;
      assert.equal(readFileSync(path.join(t.root, "committed.txt"), "utf8"), "one\n", `${kind}: the inside commit lands`);
      assert.equal(readFileSync(path.join(t.root, "loose.txt"), "utf8"), "two\n", `${kind}: loose edits land`);
      assert.ok(git(t.root, "log", "--format=%s").split("\n").includes("work inside"), `${kind}: the commit keeps its message`);
      assert.equal(git(t.root, "status", "--porcelain"), "", `${kind}: the host worktree is clean after landing`);
    } finally {
      if (!closed) await session.close().catch(() => {});
    }
  });
}

test("a scheduled run's staged tools have the common tools", async () => {
  const t = lab();
  const dir = path.join(t.home, "stage-run");
  mkdirSync(dir);
  const staged = await stageScheduled({ cwd: t.root, project: "demo", harness: "claude", dir, env: t.env, log: () => {} });
  assertCommon(path.join(staged.tools, "bin"), "scheduled run");
  await assertGitLibs(path.join(staged.tools, "lib"), "scheduled run", t.env);
  assertDefaultsPeers(path.join(staged.home, ".config", "ai-collab", "defaults.json"), "scheduled run");
});

test("a builder's staged tools have the common tools", async () => {
  const t = lab();
  git(t.root, "branch", "builder");
  const paths = builderPaths("contract", t.env);
  await stageBuilder({ root: t.root, worktree: t.root, branch: "builder", base: t.head, harness: "claude", project: "demo" }, paths, { env: t.env, log: () => {} });
  assertCommon(path.join(paths.stage, "tools", "bin"), "builder");
  await assertGitLibs(path.join(paths.stage, "tools", "lib"), "builder", t.env);
  assertDefaultsPeers(path.join(paths.stage, "home", ".config", "ai-collab", "defaults.json"), "builder");
});
