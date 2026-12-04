// A script run from a service with no useful PATH still finds the node that runs the UI server, and ~/.local/bin.
import assert from "node:assert/strict";
import path from "node:path";
import { after, test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createRunRequest, decideRun, scriptEnv, sha256, waitForRun } from "../lib/run-terminal.ts";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NODE_DIR = path.dirname(process.execPath);

test("scriptEnv puts node's folder and ~/.local/bin in front of PATH only when missing", () => {
  assert.equal(scriptEnv({ PATH: "/usr/bin:/bin", HOME: "/home/x" }).PATH, `${NODE_DIR}:/home/x/.local/bin:/usr/bin:/bin`);
  assert.equal(scriptEnv({ HOME: "/home/x" }).PATH, `${NODE_DIR}:/home/x/.local/bin`);
  const kept = `/usr/bin:${NODE_DIR}:/home/x/.local/bin`;
  assert.equal(scriptEnv({ PATH: kept, HOME: "/home/x" }).PATH, kept);
  const stripped = scriptEnv({ PATH: "/bin", HOME: "/h", AI_COLLAB_TOKEN: "t", NODE_OPTIONS: "--x" });
  assert.equal(stripped.AI_COLLAB_TOKEN, undefined);
  assert.equal(stripped.NODE_OPTIONS, undefined);
});

test("a script run with PATH=/usr/bin:/bin can call node", async () => {
  const env = { ...peerEnv({ url: "http://127.0.0.1:9" }, { peer: "claude" }), AI_COLLAB_RUN_IN_TERMINAL: "1", PATH: "/usr/bin:/bin" };
  const cfg = loadConfig(env, { session: "0123456789abcdef" });
  const cwd = tempDir({ after }, "ai-collab-run-path-");
  const script = "node -e 'console.log(process.execPath)'\n";
  const { id } = createRunRequest(cfg, { script, cwd, reason: "node on PATH" }, env);
  decideRun({ stateDir: cfg.stateDir, project: cfg.project, id, decision: "run", sha256: sha256(script), env });
  const done = await waitForRun(cfg, id, 10);
  assert.equal(done.exitCode, 0, done.stderrTail);
  assert.equal(done.stdoutTail, process.execPath + "\n");
});
