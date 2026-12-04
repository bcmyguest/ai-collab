// Harness² phase 3: an owned host start sends the brief alone; the lesson note reaches the session through the
// hook's SessionStart context (test/lessons-hook.test.mjs). Only an OpenShell sandbox carries it in the prompt.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gitRepo } from "./helpers/runner-ctx.mjs";
import { loadConfig } from "../lib/config.ts";
import { lessonsDir, storeLessons } from "../lib/lessons.ts";
import { openDurable } from "../lib/durable.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

async function withRunner(t, extraEnv, run) {
  const fake = await startFakeNtfy();
  const home = tempDir(fileEnd, "temmo-runner-lessons-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_TIMEOUT_MS: "2000", ...extraEnv,
  };
  const cfg = loadConfig(env, { cwd: root });
  storeLessons(lessonsDir(env.TEMMO_STATE_DIR, "demo", "codex"), "codex", [
    { cue: "running the Python tests", lesson: "use uv run pytest", evidence: "bare pytest was missing" },
  ]);
  const adapter = createFakeAdapter({ harness: "codex" });
  const runner = createRunner({ projects: [cfg], adapters: new Map([["codex", adapter]]), durable: openDurable(path.join(home, "state", "runner.db")), env, startGapMs: 0, watch: false });
  await runner.boot();
  try {
    await run({ runner, adapter });
  } finally {
    await runner.stop();
    await fake.close();
  }
}

async function firstSend(adapter) {
  const end = Date.now() + 4000;
  for (;;) {
    const sent = adapter.calls.find((c) => c.op === "send");
    if (sent) return sent.text;
    if (Date.now() > end) throw new Error("no prompt was sent");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("an owned host start sends the brief alone; the note rides the hook, not the prompt", (t) => withRunner(t, {}, async ({ runner, adapter }) => {
  assert.equal((await runner.start({ project: "demo", harness: "codex", prompt: "fix the flaky test", place: "folder" })).status, "started");
  assert.equal(await firstSend(adapter), "fix the flaky test");
}));

test("TEMMO_LESSONS=off sends the brief alone", (t) => withRunner(t, { TEMMO_LESSONS: "off" }, async ({ runner, adapter }) => {
  assert.equal((await runner.start({ project: "demo", harness: "codex", prompt: "fix the flaky test", place: "folder" })).status, "started");
  assert.equal(await firstSend(adapter), "fix the flaky test");
}));
