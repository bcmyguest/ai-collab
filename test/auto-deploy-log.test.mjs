// The auto-deploy tick's journal line names the deploy's outcome, never a bare "ok".
import assert from "node:assert/strict";
import { test } from "node:test";
import { journalSource } from "../lib/analyze-sources.ts";
import { tickFn } from "../runner/schedules.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const logged = async (entry, script) => {
  const lines = [];
  const cwd = tempDir(fileEnd, "temmo-auto-deploy-log-");
  const command = [process.execPath, "-e", script];
  await tickFn({ name: "auto-deploy", cwd, command, timeoutMs: 5000, ...entry }, { env: { TEMMO_SCOPE: "off", PATH: process.env.PATH, ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) }, log: (line) => lines.push(line), projects: [] })(new Date(0), new Date(0), { step: (_name, run) => run() });
  return lines;
};

test("a deferred deploy logs its reason on the ok line", async () => {
  const lines = await logged({ reportsOutcome: true }, "console.log('deferred: 3 turn(s) in flight (claude#a, claude#b, codex#c) since 2026-12-05T15:06:00.000Z')");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^auto-deploy: ok \(deferred: 3 turn\(s\) in flight \(claude#a, claude#b, codex#c\) since 2026-12-05T15:06:00\.000Z\) in \d+ ms$/);
  // The journal analyzer still counts it as one ok run.
  const raw = JSON.stringify({ __REALTIME_TIMESTAMP: "1000000", MESSAGE: `temmo-runner: ${lines[0]}` });
  const { scheduleRuns } = await journalSource({ run: () => raw }).load();
  assert.deepEqual(scheduleRuns.map(({ name, ok }) => [name, ok]), [["auto-deploy", true]]);
});

test("an outcome-reporting tick that printed nothing says so", async () => {
  const lines = await logged({ reportsOutcome: true }, "");
  assert.match(lines[0], /^auto-deploy: ok \(no outcome printed\) in \d+ ms$/);
});

test("other schedules keep the plain ok line", async () => {
  const lines = await logged({}, "console.log('anything')");
  assert.match(lines[0], /^auto-deploy: ok in \d+ ms$/);
});
