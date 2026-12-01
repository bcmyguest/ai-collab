// A schedule tick's log line says why it did not run, and a tick cut by a runner restart is not counted as a failure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { journalSource } from "../lib/analyze-sources.ts";
import { tickFn } from "../runner/schedules.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const logged = async (wf, command = ["true"]) => {
  const lines = [];
  const cwd = tempDir(fileEnd, "ai-collab-tick-log-");
  await tickFn({ name: "auto-deploy", cwd, command, timeoutMs: 2000 }, { env: { AI_COLLAB_SCOPE: "off", PATH: process.env.PATH }, log: (line) => lines.push(line), projects: [] })(new Date(0), new Date(0), wf);
  return lines;
};

test("a tick the runner restart cut logs that it was not re-run, not a 0 ms failure", async () => {
  const lines = await logged({ step: (_name, _run, { onCut }) => onCut() });
  assert.deepEqual(lines, ["auto-deploy: runner restarted during the run; not re-run"]);
});

test("a refused tick logs the refusal", async () => {
  const lines = await logged({ step: (_name, run) => run() }, ["cursor-agent", "-p", "--force", "tick"]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^auto-deploy: failed \(refused to run cursor with --force on the host.*\) in 0 ms$/);
});

test("a command that exits non-zero logs its exit code and its error line", async () => {
  const script = "console.log('starting'); console.error(\"Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/config.mjs'\"); console.error('    at resolve (node:internal)'); process.exit(1)";
  const lines = await logged({ step: (_name, run) => run() }, [process.execPath, "-e", script]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^auto-deploy: failed \(exit 1: Error \[ERR_MODULE_NOT_FOUND\]: Cannot find module '\/x\/config\.mjs'\) in \d+ ms$/);
  const quiet = await logged({ step: (_name, run) => run() }, [process.execPath, "-e", "console.log('last words'); process.exit(3)"]);
  assert.match(quiet[0], /^auto-deploy: failed \(exit 3: last words\) in \d+ ms$/);
});

test("the journal analyzer counts failures that carry a reason and skips cut ticks", async () => {
  const line = (message, ms) => JSON.stringify({ __REALTIME_TIMESTAMP: String(ms * 1000), MESSAGE: `ai-collab-runner: ${message}` });
  const raw = [
    line("auto-deploy: ok in 700 ms", 1000),
    line("pm: failed (timed out) in 900000 ms", 2000),
    line("pm: failed (New work is paused for this project) in 0 ms", 3000),
    line("auto-deploy: runner restarted during the run; not re-run", 4000),
  ].join("\n");
  const { scheduleRuns } = await journalSource({ run: () => raw }).load();
  assert.deepEqual(scheduleRuns.map(({ name, ok, ms }) => [name, ok, ms]), [["auto-deploy", true, 700], ["pm", false, 900000], ["pm", false, 0]]);
});
