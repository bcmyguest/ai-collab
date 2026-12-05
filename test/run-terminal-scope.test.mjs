import assert from "node:assert/strict";
import path from "node:path";
import { test, after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createRunRequest, decideRun, runStatus, runWaitingSessions, sha256 } from "../lib/run-terminal.ts";
import { runTerminalUi } from "../web/server/run-terminal.ts";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ON = { TEMMO_RUN_IN_TERMINAL: "1" };
const A = "aaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbb";
const addr = (session) => "claude#" + session;

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

// Two sessions in one project, each making one request: session A's stays pending, session B's runs and fails.
function setup() {
  const env = { ...peerEnv({ url: "http://127.0.0.1:9" }, { peer: "claude" }), ...ON };
  const cwd = tempDir({ after }, "temmo-run-scope-");
  const cfgA = loadConfig(env, { session: A });
  const cfgB = loadConfig(env, { session: B });
  const pending = createRunRequest(cfgA, { script: "echo pending", cwd, reason: "pending for A" }, env);
  const script = "exit 3";
  const failed = createRunRequest(cfgB, { script, cwd, reason: "failed for B" }, env);
  decideRun({ stateDir: cfgB.stateDir, project: cfgB.project, id: failed.id, decision: "run", sha256: sha256(script), env });
  return { env, cfgA, cfgB, pending, failed };
}

const ids = (snapshot) => (snapshot.runRequests || []).map((request) => request.id).sort();

test("a run request shows only in the view of the session that made it, pending or failed", async () => {
  const { env, cfgA, cfgB, pending, failed } = setup();
  const ui = runTerminalUi({ env, broadcast: () => {} });
  await until(() => runStatus(cfgB.stateDir, cfgB.project, failed.id).status === "done");
  assert.equal(runStatus(cfgB.stateDir, cfgB.project, failed.id).status, "done");

  assert.deepEqual(ids(ui.snapshot(cfgA, [addr(A)])), [pending.id]);
  assert.deepEqual(ids(ui.snapshot(cfgB, [addr(B)])), [failed.id]);
  // A's view never lists B's failed run, and B's view never lists A's pending one.
  assert.ok(!ids(ui.snapshot(cfgA, [addr(A)])).includes(failed.id));
  assert.ok(!ids(ui.snapshot(cfgB, [addr(B)])).includes(pending.id));
});

test("a thread view lists the run requests of its sessions, and a project view lists none", async () => {
  const { env, cfgA, cfgB, pending, failed } = setup();
  const ui = runTerminalUi({ env, broadcast: () => {} });
  await until(() => runStatus(cfgB.stateDir, cfgB.project, failed.id).status === "done");

  assert.deepEqual(ids(ui.snapshot(cfgA, [addr(A), addr(B)])), [pending.id, failed.id].sort());
  assert.deepEqual(ids(ui.snapshot(cfgA, [])), []);
});

test("a pending request waits its session until it is decided or expires", async () => {
  const { cfgA, cfgB, pending, failed } = setup();
  // B's run finishes before the state dir is removed, so it never writes into a deleted dir.
  await until(() => runStatus(cfgB.stateDir, cfgB.project, failed.id).status === "done");
  const now = Date.now();
  // A's request is still open; B's ran and is no longer waiting for a click.
  assert.deepEqual([...runWaitingSessions(cfgA.stateDir, cfgA.project, now)], [addr(A)]);
  assert.deepEqual([...runWaitingSessions(cfgA.stateDir, cfgA.project, now + 60 * 60 * 1000)], []);
  assert.ok(pending.id && failed.id);
});
