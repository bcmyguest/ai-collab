// A pattern role started without the runner takes the configured start place, never a hardcoded folder.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { projectTeamsDir, teamFilePath } from "../lib/catalog/team-files.ts";
import { startRun } from "../lib/pattern-runs.ts";
import { tempDir } from "./helpers/tmp.mjs";

const TEAM = `digraph "duo" {
  "lead" [agent="codex", prompt="Scope it."];
  "lead" -> "done" [on="finished"];
}`;
const MODELS = { codex: [] };

// A project home whose defaults.json names startPlace, with a git checkout, the "duo" team file and fake openshell, git and codex.
function projectSetup(t, { startPlace, sandbox = "" }) {
  const home = tempDir(t, "start-place-pattern-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  for (const name of ["openshell", "git", "codex"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const root = path.join(home, "repo");
  mkdirSync(path.join(root, ".git"), { recursive: true });
  const config = path.join(home, ".config", "ai-collab");
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root, project: "demo", url: "http://127.0.0.1:9", peers: "claude,codex" }]));
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ startPlace }));
  const file = teamFilePath(projectTeamsDir(root), "duo");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, TEAM);
  const env = {
    HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_STATE_HOME: path.join(home, "state"), PATH: bin + path.delimiter + process.env.PATH,
    AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "operator", AI_COLLAB_PEERS: "claude,codex", AI_COLLAB_URL: "http://127.0.0.1:9",
    ...(sandbox ? { AI_COLLAB_OPENSHELL_SANDBOX: sandbox } : {}),
  };
  return { env, cfg: loadConfig(env) };
}

test("a pattern role started without the runner takes the configured start place", async (t) => {
  for (const [startPlace, sandbox, expected] of [["openshell", "shared-box", "openshell"], ["worktree", "", "worktree"], ["folder", "shared-box", "folder"], ["openshell", "", "folder"]]) {
    const { env, cfg } = projectSetup(t, { startPlace, sandbox });
    const starts = [];
    await startRun(cfg, "duo", "ship it", env, { start: async (_cfg, options) => { starts.push(options); return { status: "started", session: "codex#0123456789abcdef" }; }, models: MODELS });
    assert.equal(starts[0].place, expected, `startPlace ${startPlace}, shared sandbox ${sandbox || "none"}`);
    assert.equal(starts[0].patternRun, undefined, "only a runner run names its pattern run");
  }
});
