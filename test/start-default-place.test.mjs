import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { alertLimit, chooseLimit } from "../lib/limit-alert.ts";
import { teamStart } from "../lib/catalog/roster.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const UUID = "7a1c2e3d-4b5f-4a6e-9d8c-1b2a3c4d5e6f";
const LIMIT = { window: "five_hour", windowName: "5-hour", resetsAt: null, wording: true, verified: true, source: "test" };

// A project home whose defaults.json names startPlace, with a git checkout, a team "light" and fake openshell, git and codex on PATH.
async function projectSetup(t, { startPlace, sandbox = "" }) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "start-place-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  for (const name of ["openshell", "git", "codex"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const root = path.join(home, "repo");
  mkdirSync(path.join(root, ".git"), { recursive: true });
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex", teams: { light: ["codex"] } }]));
  writeFileSync(path.join(home, ".config", "ai-collab", "defaults.json"), JSON.stringify({ startPlace }));
  const env = {
    ...peerEnv(fake, { peer: "alice", stateDir: path.join(home, "state"), AI_COLLAB_PEERS: "alice,claude,codex" }),
    HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), PATH: bin + path.delimiter + process.env.PATH,
    ...(sandbox ? { AI_COLLAB_OPENSHELL_SANDBOX: sandbox } : {}),
  };
  return { env, cfg: loadConfig(env), root };
}

const recorder = (calls) => async (_cfg, args) => { calls.push(args); return { status: "started", detail: "started", session: "codex#0123456789abcdef" }; };

test("a limit replacement takes the configured OpenShell place and keeps the session's folder", async (t) => {
  const { env, cfg, root } = await projectSetup(t, { startPlace: "openshell", sandbox: "shared-box" });
  const sessionCfg = { ...cfg, session: sessionLabel(UUID) };
  const cwd = path.join(root, ".claude", "worktrees", "w1");
  await recordSession(sessionCfg, { id: UUID, cwd, harness: "claude", event: "start", name: "Fix the redirect", model: "claude-opus-5-5" });
  const sent = await alertLimit(sessionCfg, { harness: "claude", limit: LIMIT, env, listed: async () => ({ claude: [], codex: ["gpt-5"], cursor: [], opencode: [] }), available: () => ["codex"] });
  const calls = [];
  const out = await chooseLimit(cfg, { id: sent.id, label: "codex:gpt-5", start: recorder(calls), env });
  assert.equal(out.status, "started");
  assert.equal(calls[0].place, "openshell");
  assert.equal(calls[0].origin, cwd);
});

test("a limit replacement stays in the session's folder when the configured place is a new worktree", async (t) => {
  const { env, cfg, root } = await projectSetup(t, { startPlace: "worktree" });
  const sessionCfg = { ...cfg, session: sessionLabel(UUID) };
  const cwd = path.join(root, ".claude", "worktrees", "w1");
  await recordSession(sessionCfg, { id: UUID, cwd, harness: "claude", event: "start", name: "Fix the redirect", model: "claude-opus-5-5" });
  const sent = await alertLimit(sessionCfg, { harness: "claude", limit: LIMIT, env, listed: async () => ({ claude: [], codex: ["gpt-5"], cursor: [], opencode: [] }), available: () => ["codex"] });
  const calls = [];
  await chooseLimit(cfg, { id: sent.id, label: "codex:gpt-5", start: recorder(calls), env });
  assert.equal(calls[0].place, "folder");
  assert.equal(calls[0].origin, cwd);
});

test("a team member start takes the configured place, not a hardcoded folder", async (t) => {
  for (const [startPlace, sandbox, expected] of [["openshell", "shared-box", "openshell"], ["worktree", "", "worktree"], ["folder", "shared-box", "folder"]]) {
    const { env } = await projectSetup(t, { startPlace, sandbox });
    const cfg = loadConfig({ ...env, AI_COLLAB_PEER: "operator" });
    const calls = [];
    await teamStart(cfg, "light", "codex", "fix tests", env, { start: recorder(calls), models: { codex: [] } });
    assert.equal(calls[0].place, expected, `startPlace ${startPlace}`);
  }
});
