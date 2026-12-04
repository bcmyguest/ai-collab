// An approved run outlives the UI server that started it: its own scope under systemd, its output and exit in files.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.ts";
import { createRunRequest, decideRun, runStatus, sha256, waitForRun } from "../lib/run-terminal.ts";
import { runTerminalUi } from "../web/server/run-terminal.ts";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "0123456789abcdef";
const LIB = fileURLToPath(new URL("../lib/run-terminal.ts", import.meta.url));

function setup(extra = {}) {
  const env = { ...peerEnv({ url: "http://127.0.0.1:9" }, { peer: "claude" }), AI_COLLAB_RUN_IN_TERMINAL: "1", ...extra };
  const cfg = loadConfig(env, { session: SESSION });
  const cwd = tempDir({ after }, "ai-collab-run-restart-");
  return { env, cfg, cwd };
}

// Approves the run in a separate node process that exits at once, as a UI server does when a deploy restarts it.
function approveAndExit(cfg, id, script, env) {
  const code = `const { decideRun } = await import(${JSON.stringify(LIB)});
decideRun(JSON.parse(process.argv[1]));
process.exit(0);`;
  const args = { stateDir: cfg.stateDir, project: cfg.project, id, decision: "run", sha256: sha256(script), env };
  const exited = spawnSync(process.execPath, ["--input-type=module", "-e", code, JSON.stringify(args)], { encoding: "utf8" });
  assert.equal(exited.status, 0, exited.stderr);
}

const quietUi = (env) => runTerminalUi({ env, broadcast: () => {} });

test("a run keeps going when its server exits, and the next server reports its exit and output", async () => {
  const { env, cfg, cwd } = setup();
  const script = "sleep 1\necho finished\necho warn >&2\nexit 7\n";
  const { id } = createRunRequest(cfg, { script, cwd, reason: "build" }, env);
  approveAndExit(cfg, id, script, env);
  assert.equal(runStatus(cfg.stateDir, cfg.project, id).status, "running");
  const ui = quietUi(env);
  ui.watch(cfg);
  try {
    assert.equal(runStatus(cfg.stateDir, cfg.project, id).status, "running", "a live run is adopted, not lost");
    const done = await waitForRun(cfg, id, 10);
    assert.equal(done.status, "done");
    assert.equal(done.exitCode, 7);
    assert.equal(done.stdoutTail, "finished\n");
    assert.equal(done.stderrTail, "warn\n");
  } finally {
    ui.close();
  }
});

test("a run that finished while no server ran is recorded as done, not lost", async () => {
  const { env, cfg, cwd } = setup();
  const script = "echo quick\n";
  const { id } = createRunRequest(cfg, { script, cwd, reason: "quick" }, env);
  approveAndExit(cfg, id, script, env);
  const dir = path.join(cfg.stateDir, cfg.project, "run-terminal", id);
  const end = Date.now() + 5000;
  while (spawnSync("test", ["-e", path.join(dir, "exit")]).status !== 0) {
    assert.ok(Date.now() < end, "the wrapper wrote no exit file");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const ui = quietUi(env);
  ui.watch(cfg);
  try {
    const done = await waitForRun(cfg, id, 5);
    assert.equal(done.status, "done");
    assert.equal(done.exitCode, 0);
    assert.equal(done.stdoutTail, "quick\n");
  } finally {
    ui.close();
  }
});

test("under systemd a run starts in its own transient scope", async () => {
  const dir = tempDir({ after }, "ai-collab-systemd-run-");
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "args.log");
  mkdirSync(bin);
  // A stand-in systemd-run: logs its arguments, then runs the command after "--" as the real one does with --scope.
  writeFileSync(path.join(bin, "systemd-run"), `#!/bin/bash\nprintf '%s\\n' "$@" > '${log}'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`);
  chmodSync(path.join(bin, "systemd-run"), 0o755);
  const { env, cfg, cwd } = setup({ INVOCATION_ID: "abc", PATH: `${bin}:${process.env.PATH}` });
  const script = "echo scoped\n";
  const { id } = createRunRequest(cfg, { script, cwd, reason: "scope" }, env);
  decideRun({ stateDir: cfg.stateDir, project: cfg.project, id, decision: "run", sha256: sha256(script), env });
  const done = await waitForRun(cfg, id, 10);
  assert.equal(done.exitCode, 0);
  assert.equal(done.stdoutTail, "scoped\n");
  assert.equal(done.unit, `ai-collab-run-${id}`);
  const args = readFileSync(log, "utf8").split("\n");
  for (const flag of ["--user", "--scope", "--collect", `--unit=ai-collab-run-${id}`]) assert.ok(args.includes(flag), flag);
});

test("AI_COLLAB_RUN_SCOPE=0 runs the script without systemd-run", async () => {
  const { env, cfg, cwd } = setup({ INVOCATION_ID: "abc", AI_COLLAB_RUN_SCOPE: "0", PATH: `/nonexistent-systemd-run:${process.env.PATH}` });
  const script = "echo plain\n";
  const { id } = createRunRequest(cfg, { script, cwd, reason: "plain" }, env);
  decideRun({ stateDir: cfg.stateDir, project: cfg.project, id, decision: "run", sha256: sha256(script), env });
  const done = await waitForRun(cfg, id, 10);
  assert.equal(done.stdoutTail, "plain\n");
  assert.equal(done.unit, undefined);
});
