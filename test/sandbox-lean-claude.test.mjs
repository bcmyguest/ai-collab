// A sandboxed runner Claude gets the builders' lean settings and drops the tools a sandbox never uses; a host one gets neither.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeAdapter } from "../runner/adapters/claude.ts";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import { CLAUDE_LEAN_SETTINGS, claudeSettings } from "../lib/builder/policy.ts";
import { CLAUDE_CODE_MODE_ENV } from "../lib/code-mode.ts";
import { permissionSettings } from "../runner/contract.ts";
import { fakeClaudeQuery } from "./helpers/fake-claude-query.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);

// A git worktree, a Claude login and a fake Claude binary for the fake openshell to stage.
function lab() {
  const home = tempDir(fileEnd, "ai-collab-lean-claude-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "a.txt"), "a\n");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  writeFileSync(path.join(home, ".claude", ".credentials.json"), "{}\n", { mode: 0o600 });
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  const claude = path.join(home, "claude-bin");
  writeFileSync(claude, "#!/bin/sh\n", { mode: 0o755 });
  const env = { PATH: process.env.PATH, HOME: home, AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_CLAUDE_BIN: claude, FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json") };
  return { root, env };
}

const ctx = () => ({ emit: () => {}, log: () => {}, signal: new AbortController().signal });
const options = (t, place, extra = {}) => ({ project: "demo", cwd: t.root, place, permissionMode: "auto", permission: permissionSettings("claude", "auto", place).settings, env: t.env, ...extra });
const SANDBOX_ONLY = ["RemoteTrigger", "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "Artifact", "ArtifactData", "Workflow", "PushNotification", "EnterWorktree", "ExitWorktree"];
const KEPT = ["Skill", "WebFetch", "WebSearch", "Monitor", "Bash", "Read", "Edit", "Write"];

test("a boxed Claude session gets the lean settings and drops remote, schedule and artifact tools, keeping skills, web and its MCP servers", async () => {
  const t = lab();
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: createClaudeSandbox({ env: t.env }) });
  const handle = await adapter.open(options(t, "openshell", { codeMode: true }), ctx());
  try {
    const { settings, disallowedTools, mcpServers, strictMcpConfig } = fake.queries[0].options;
    for (const [key, value] of Object.entries({ disableBundledSkills: true, disableRemoteControl: true, disableArtifact: true, disableWorkflows: true, remoteControlAtStartup: false, autoMemoryEnabled: false })) {
      assert.deepEqual(settings[key], value, key);
    }
    assert.equal(settings.enabledPlugins["cc-plugin-plugin-authoring@builtin"], false);
    assert.equal(settings.env[CLAUDE_CODE_MODE_ENV], "1", "code mode stays in the same flag settings");
    for (const tool of SANDBOX_ONLY) assert.ok(disallowedTools.includes(tool), `${tool} is dropped`);
    for (const tool of KEPT) assert.ok(!disallowedTools.includes(tool), `${tool} stays`);
    assert.deepEqual(Object.keys(mcpServers), ["ai-collab", "ai-collab-code"]);
    assert.equal(strictMcpConfig, true);
  } finally {
    await handle.close();
  }
});

test("a managed boxed Claude session keeps its subagent ban beside the lean deny list", async () => {
  const t = lab();
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: createClaudeSandbox({ env: t.env }) });
  const handle = await adapter.open(options(t, "openshell", { managed: true }), ctx());
  try {
    const { disallowedTools, settings } = fake.queries[0].options;
    for (const tool of ["Agent", "Task", "RemoteTrigger", "CronCreate"]) assert.ok(disallowedTools.includes(tool), tool);
    assert.equal(settings.disableBundledSkills, true);
  } finally {
    await handle.close();
  }
});

test("a host Claude session keeps the operator's own settings: no lean keys, no extra deny list", async () => {
  const t = lab();
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: createClaudeSandbox({ env: t.env }) });
  const handle = await adapter.open(options(t, "folder", { codeMode: false }), ctx());
  try {
    const { settings, disallowedTools } = fake.queries[0].options;
    assert.deepEqual(settings, { env: { [CLAUDE_CODE_MODE_ENV]: "0" } });
    assert.equal(disallowedTools, undefined);
  } finally {
    await handle.close();
  }
});

test("builders and runner sessions share one lean settings block", () => {
  const builder = claudeSettings([]);
  for (const [key, value] of Object.entries(CLAUDE_LEAN_SETTINGS)) assert.deepEqual(builder[key], value, key);
  assert.equal(builder.includeGitInstructions, false, "a builder still drops the git instructions");
  assert.equal(CLAUDE_LEAN_SETTINGS.includeGitInstructions, undefined, "a session commits and opens PRs, so it keeps them");
});
