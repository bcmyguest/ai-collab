// A Run click pushes the running card at once: the folder watch cannot see result.json, and a silent script prints nothing to flush.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createRunRequest, decideRun, runStatus, sha256, waitForRun } from "../lib/run-terminal.ts";
import { runOperations } from "../web/lib/a2ui-run.js";
import { decidedLabel } from "../web/lib/run-row.ts";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "0123456789abcdef";

test("a run pushes the running card before its script prints anything", async () => {
  const env = { ...peerEnv({ url: "http://127.0.0.1:9" }, { peer: "claude" }), AI_COLLAB_RUN_IN_TERMINAL: "1" };
  const cfg = loadConfig(env, { session: SESSION });
  const cwd = tempDir({ after }, "ai-collab-run-");
  const script = "sleep 0.3\n";
  const created = createRunRequest(cfg, { script, cwd, reason: "test" }, env);
  let updates = 0;
  const decided = decideRun({ stateDir: cfg.stateDir, project: cfg.project, id: created.id, decision: "run", sha256: sha256(script), onUpdate: () => { updates += 1; }, env });
  assert.equal(decided.status, "running");
  assert.equal(updates, 1);
  assert.equal(runStatus(cfg.stateDir, cfg.project, created.id).status, "running");
  assert.equal((await waitForRun(cfg, created.id, 10)).status, "done");
  assert.equal(updates, 2);
});

test("a decided row reads failed for a run that did not exit 0, done for exit 0, and keeps other statuses", () => {
  assert.equal(decidedLabel({ status: "done", exitCode: 0, signal: null, timedOut: false }), "done");
  assert.equal(decidedLabel({ status: "done", exitCode: 125, signal: null, timedOut: false }), "failed");
  assert.equal(decidedLabel({ status: "done", exitCode: null, signal: "SIGTERM", timedOut: false }), "failed");
  assert.equal(decidedLabel({ status: "done", exitCode: null, signal: "SIGTERM", timedOut: true }), "failed");
  assert.equal(decidedLabel({ status: "done", exitCode: null, signal: null, error: "spawn bash ENOENT" }), "failed");
  for (const status of ["running", "lost", "rejected", "expired", "refused"]) assert.equal(decidedLabel({ status }), status);
  assert.equal(decidedLabel({ status: "pending" }), "expired");
});

test("a decided card folds its script; a pending one shows it", () => {
  const base = { id: "a".repeat(24), session: `claude#${SESSION}`, cwd: "/tmp", reason: "r", script: "ls", sha256: sha256("ls"), expiresAt: Date.now() + 60_000, timeoutS: 5 };
  const script = ops => ops[1].updateComponents.components.find(component => component.id === "script");
  assert.equal(script(runOperations({ ...base, status: "pending" })).collapsed, undefined);
  for (const status of ["running", "done", "rejected", "refused"]) {
    assert.equal(script(runOperations({ ...base, status, exitCode: 0, durationMs: 1 })).collapsed, true, status);
  }
});
