import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveStage, stageForCommand } from "../harness-core/stage.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const BIN = fileURLToPath(new URL("../harness-core/bin/harness.mjs", import.meta.url));
const HOOK = fileURLToPath(new URL("../scripts/ai-collab-hook.mjs", import.meta.url));
const ID = "44444444-4444-4444-8444-444444444444";

function runHook(args, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => resolve(JSON.parse(out)));
    child.stdin.end(JSON.stringify(input));
  });
}

const context = (out) => out.hookSpecificOutput?.additionalContext || "";

test("stageForCommand maps commit, push and land commands", () => {
  const hits = [
    ["git commit -m x", "commit"],
    ["git commit", "commit"],
    ["cd repo && git commit -m x", "commit"],
    ["git -C /tmp/repo commit -m x", "commit"],
    ["rtk git commit -m x", "commit"],
    ["git push", "push"],
    ["cd x && git push -u origin HEAD", "push"],
    ["git -C /tmp/repo push origin main", "push"],
    ["rtk git push", "push"],
    ["ai-collab land request", "pr"],
    ["ai-collab land finish branch --proof p.md", "pr"],
    ["cd ai-collab && ai-collab land request", "pr"],
  ];
  for (const [cmd, stage] of hits) assert.equal(stageForCommand(cmd), stage, cmd);
});

test("stageForCommand returns null for anything that is not commit, push or land", () => {
  const misses = [
    "git commit-tree x",
    "git commit-tree -p head tree",
    "git log --oneline",
    "git log --grep commit",
    "git status",
    "ls",
    "npm test",
    "ai-collab send all hi",
    "ai-collab task list",
    "",
  ];
  for (const cmd of misses) assert.equal(stageForCommand(cmd), null, cmd);
  assert.equal(stageForCommand(undefined), null);
});

test("resolveStage layers project over user dir over built-in", (t) => {
  const repo = tempDir(t, "h2-layer-repo-");
  const user = tempDir(t, "h2-layer-user-");
  const env = { HARNESS_CONFIG_DIR: user, HOME: tempDir(t, "h2-layer-home-") };
  mkdirSync(path.join(repo, ".git"));

  const builtin = resolveStage("commit", { cwd: repo, env });
  assert.ok(builtin, "the built-in layer always answers");
  assert.ok(builtin.path.endsWith(path.join("harness-core", "stages", "commit.md")), builtin.path);
  assert.match(builtin.text, /Commit/);

  mkdirSync(path.join(user, "stages"));
  writeFileSync(path.join(user, "stages", "commit.md"), "user commit text\n");
  assert.equal(resolveStage("commit", { cwd: repo, env }).path, path.join(user, "stages", "commit.md"));

  mkdirSync(path.join(repo, ".harness", "stages"), { recursive: true });
  writeFileSync(path.join(repo, ".harness", "stages", "commit.md"), "project commit text\n");
  const deep = path.join(repo, "sub", "dir");
  mkdirSync(deep, { recursive: true });
  const found = resolveStage("commit", { cwd: deep, env });
  assert.equal(found.path, path.join(repo, ".harness", "stages", "commit.md"), "the git root layer wins");
  assert.equal(found.text.trim(), "project commit text");

  assert.equal(resolveStage("nope", { cwd: repo, env }), null, "unknown stage");
});

test("the CLI prints the resolved stage and exits 1 on no match", (t) => {
  const repo = tempDir(t, "h2-cli-");
  const env = { HARNESS_CONFIG_DIR: tempDir(t, "h2-cli-user-"), HOME: tempDir(t, "h2-cli-home-") };
  mkdirSync(path.join(repo, ".harness", "stages"), { recursive: true });
  writeFileSync(path.join(repo, ".harness", "stages", "push.md"), "PUSH-STAGE\n");
  const run = (args) => spawnSync(process.execPath, [BIN, ...args], { cwd: repo, env: { ...process.env, ...env }, encoding: "utf8" });

  const byName = run(["stage", "push"]);
  assert.equal(byName.status, 0);
  assert.match(byName.stdout, /PUSH-STAGE/);

  const byCommand = run(["stage", "--command", "git push"]);
  assert.equal(byCommand.status, 0);
  assert.match(byCommand.stdout, /PUSH-STAGE/);

  assert.equal(run(["stage", "commit"]).status, 0, "the built-in commit stage resolves");
  assert.equal(run(["stage", "nope"]).status, 1);
  assert.equal(run(["stage", "--command", "ls"]).status, 1);
  assert.equal(run([]).status, 1);
});

test("the read-gate hook shows the stage file at ship time and nothing else", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const repo = tempDir(t, "h2-hook-");
  mkdirSync(path.join(repo, ".git"));
  mkdirSync(path.join(repo, ".harness", "stages"), { recursive: true });
  writeFileSync(path.join(repo, ".harness", "stages", "commit.md"), "SIGN OFF BEFORE COMMITTING\n");
  writeFileSync(path.join(repo, ".harness", "stages", "pr.md"), "FILL THE TEMPLATE\n");
  const env = peerEnv(fake, {
    peer: "claude",
    HARNESS_CONFIG_DIR: tempDir(t, "h2-hook-user-"),
    // A sandboxed toolchain node may need LD_LIBRARY_PATH to start; unset on CI, where the value drops out.
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
  });
  const base = { session_id: ID, cwd: repo };
  const gate = (input) => runHook(["--read-gate", "--host", "claude"], { ...base, hook_event_name: "PreToolUse", ...input }, env);

  const commit = await gate({ tool_name: "Bash", tool_input: { command: "git commit -m x" } });
  assert.match(context(commit), /\[harness\] commit stage \(.*\.harness\/stages\/commit\.md\):/);
  assert.match(context(commit), /SIGN OFF BEFORE COMMITTING/);
  assert.equal(commit.hookSpecificOutput.hookEventName, "PreToolUse");

  const pr = await gate({ tool_name: "mcp__plugin_ai-collab_ai-collab__request_pr", tool_input: {} });
  assert.match(context(pr), /\[harness\] pr stage \(.*\.harness\/stages\/pr\.md\):/);
  assert.match(context(pr), /FILL THE TEMPLATE/);

  assert.deepEqual(await gate({ tool_name: "Bash", tool_input: { command: "ls" } }), {}, "ls gets no stage text");
  assert.deepEqual(await gate({ tool_name: "Bash", tool_input: { command: "git log --oneline" } }), {}, "git log gets no stage text");
});

test("Codex, Cursor, OpenCode and Pi get the stage once, as a denial, then the call passes", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const repo = tempDir(t, "h2-deny-");
  mkdirSync(path.join(repo, ".git"));
  mkdirSync(path.join(repo, ".harness", "stages"), { recursive: true });
  writeFileSync(path.join(repo, ".harness", "stages", "push.md"), "REBASE FIRST\n");
  writeFileSync(path.join(repo, ".harness", "stages", "pr.md"), "FILL THE TEMPLATE\n");
  const env = (peer) => peerEnv(fake, {
    peer,
    HARNESS_CONFIG_DIR: tempDir(t, "h2-deny-user-"),
    TMPDIR: tempDir(t, "h2-deny-tmp-"),
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
  });
  const reasonOf = (out) => out.hookSpecificOutput?.permissionDecisionReason || out.agent_message || "";
  const cases = [
    { host: "codex", args: ["--activity", "--host", "codex"], input: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push" } } },
    { host: "cursor", args: ["--read-gate", "--host", "cursor"], input: { hook_event_name: "beforeShellExecution", command: "git push" } },
    { host: "opencode", args: ["--read-gate", "--host", "opencode"], input: { hook_event_name: "PreToolUse", tool_name: "bash", tool_input: { command: "git push" } } },
    { host: "pi", args: ["--read-gate", "--host", "pi"], input: { hook_event_name: "PreToolUse", tool_name: "bash", tool_input: { command: "git push" } } },
  ];
  for (const { host, args, input } of cases) {
    const e = env(host);
    const call = (extra) => runHook(args, { session_id: ID, cwd: repo, ...input, ...extra }, e);
    const first = await call({});
    assert.match(reasonOf(first), /\[harness\] push stage, shown once per session/, host);
    assert.match(reasonOf(first), /REBASE FIRST/, host);
    if (host === "cursor") assert.equal(first.permission, "deny");
    else assert.equal(first.hookSpecificOutput.permissionDecision, "deny", host);
    assert.equal(reasonOf(await call({})), "", `${host}: the second push passes`);
  }
  const opencode = env("opencode");
  const pr = await runHook(["--read-gate", "--host", "opencode"], { session_id: ID, cwd: repo, hook_event_name: "PreToolUse", tool_name: "ai-collab_request_pr", tool_input: {} }, opencode);
  assert.match(reasonOf(pr), /FILL THE TEMPLATE/, "an MCP request_pr under any prefix maps to the pr stage");
  const ls = await runHook(["--read-gate", "--host", "pi"], { session_id: ID, cwd: repo, hook_event_name: "PreToolUse", tool_name: "bash", tool_input: { command: "ls" } }, env("pi"));
  assert.equal(reasonOf(ls), "", "ls is never denied");
});
