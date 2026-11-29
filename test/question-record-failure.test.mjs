// A published question must be recorded or askQuestion fails: a silent miss means the Stop hook never holds the session.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { askQuestion } from "../lib/questions.ts";
import { statePath } from "../lib/state.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const SESSION = "aabbccddeeff0011";

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice" });
  return { fake, cfg: { ...loadConfig(env), session: SESSION } };
}

const sideFile = (cfg, suffix) => statePath(cfg).replace(/\.json$/, suffix);

test("ask_question errors when the wait request cannot be written", async (t) => {
  const { fake, cfg } = await setup(t);
  // A directory where the wait record belongs: every write to it fails.
  mkdirSync(sideFile(cfg, ".wait.json"), { recursive: true });
  await assert.rejects(askQuestion(cfg, "Blocked?", { seconds: 0 }), /published, but recording the wait request failed/);
  assert.equal(fake.state.publishes.length, 1);
});

test("ask_question errors when the open question cannot be written", async (t) => {
  const { fake, cfg } = await setup(t);
  mkdirSync(sideFile(cfg, ".questions.json"), { recursive: true });
  await assert.rejects(askQuestion(cfg, "Blocked?", { seconds: 0 }), /published, but recording the open question failed/);
  assert.equal(fake.state.publishes.length, 1);
});

test("ask_question errors when the wait lock stays busy", async (t) => {
  const { fake, cfg } = await setup(t);
  // A fresh ownerless lock dir: withLock waits its full waitMs, gives up, and the retry gives up too.
  mkdirSync(`${sideFile(cfg, ".wait.json")}.lock`, { recursive: true });
  await assert.rejects(askQuestion(cfg, "Busy?", { seconds: 0 }), /busy; retry/);
  assert.equal(fake.state.publishes.length, 1);
});
