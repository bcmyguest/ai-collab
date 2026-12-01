import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stopBuilder } from "../lib/builder/supervisor.ts";
import { builderPaths, writeState, readState } from "../lib/builder/state.ts";
import { tempDir } from "./helpers/tmp.mjs";

function script(file, body) {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

function setup(t, { unitState, collected = true }) {
  const home = tempDir(t, "ai-collab-builder-stop-");
  const calls = path.join(home, "calls.log");
  const env = {
    PATH: process.env.PATH, HOME: home, AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_SYSTEMCTL_BIN: script(path.join(home, "systemctl"), `echo "systemctl $*" >> ${calls}
case "$2" in
  stop) echo "Failed to stop $3.service: Unit $3.service not loaded." >&2; exit 5 ;;
  show) echo ${unitState} ;;
esac`),
    AI_COLLAB_OPENSHELL_BIN: "",
  };
  const paths = builderPaths("fix-thing", env);
  env.AI_COLLAB_OPENSHELL_BIN = script(path.join(home, "openshell"), `echo "openshell $*" >> ${calls}
case "$2" in
  list) echo '{"sandboxes":[{"name":"${paths.sandbox}"}]}' ;;
  delete) exit 0 ;;
esac`);
  writeState(paths, { id: "fix-thing", project: "demo", unit: paths.unit, sandbox: paths.sandbox, started: 1, phase: "running", sandboxCreated: true, workspaceUploaded: true, collected });
  const text = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");
  const out = { buf: "", write(s) { this.buf += s; } };
  const err = { buf: "", write(s) { this.buf += s; } };
  return { env, paths, text, out, err };
}

test("builder stop on a unit that is already gone marks it stopped and deletes its collected sandbox", async (t) => {
  const { env, paths, text, out, err } = setup(t, { unitState: "inactive" });
  assert.equal(await stopBuilder("fix-thing", { env, out, err }), 0, out.buf + err.buf);
  assert.match(text(), new RegExp(`openshell sandbox delete ${paths.sandbox}`));
  assert.equal(readState(paths).phase, "stopped");
  assert.match(out.buf, /builder-fix-thing\tstopped\tsandbox deleted/);
});

test("builder stop on a gone unit keeps a sandbox whose work was never collected", async (t) => {
  const { env, paths, text, out, err } = setup(t, { unitState: "failed", collected: false });
  assert.equal(await stopBuilder("fix-thing", { env, out, err }), 0, out.buf + err.buf);
  assert.doesNotMatch(text(), /sandbox delete/);
  assert.equal(readState(paths).phase, "stopped");
  assert.match(out.buf, /stopped\tsandbox retained/);
});

test("builder stop still reports a failure when the unit is live and refuses to stop", async (t) => {
  const { env, paths, text, out, err } = setup(t, { unitState: "active" });
  assert.equal(await stopBuilder("fix-thing", { env, out, err }), 1);
  assert.doesNotMatch(text(), /openshell/);
  assert.equal(readState(paths).phase, "running");
  assert.match(out.buf, /stop failed: Failed to stop/);
});
