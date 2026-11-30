// @pi tag starts go to the runner: pi has no CLI start argv (it runs as a runner-owned rpc session,
// runner/adapters/pi.ts), so the UI must hand the tag to the runner instead of the CLI launcher, and a
// runner that is down refuses with a system note like any other refused tag start.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8797";
const ALL = "ai-collab-demo--to--all";

async function world(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-pi-tag-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  // availableHarnesses only lists pi when the binary is on PATH; the runner fake never runs it.
  writeFileSync(path.join(bin, "pi"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(bin, "pi"), 0o755);
  const stateDir = path.join(home, "state");
  const env = { ...peerEnv(fake, { peer: "operator", stateDir, AI_COLLAB_PEERS: "claude,pi" }), HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), AI_COLLAB_SCOPE: "off", AI_COLLAB_UI_ORIGIN: "x" };
  return { fake, env, cfg: loadConfig(env) };
}

const sender = (ui) => (target, body) => ui.handle(new Request(`${base}/api/send`, {
  method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target, body }),
}), "send").then((r) => r.json());

const systemNotes = (fake, topic) => fake.state.publishes.filter((p) => p.topic === topic).map((p) => parseWireEnvelope(p.message)).filter((e) => e?.system === true);

test("an @pi:harness:model tag start goes to the runner with the model and the post as prompt", async (t) => {
  const { fake, env, cfg } = await world(t);
  const starts = [];
  const ui = createUi({
    cfg, env, models: async () => ({ pi: ["halogen/test-model"] }),
    runner: () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: "pi#52ac1bb835c92ab4" } }; } }),
  });
  t.after(() => ui.close());

  const sent = await sender(ui)("all", "@pi:halogen/test-model fix the flaky test");
  assert.match(sent.detail, /@pi:halogen\/test-model starting a new session/);
  assert.equal(starts.length, 1, "the tag start reached the runner");
  assert.equal(starts[0].harness, "pi");
  assert.equal(starts[0].model, "halogen/test-model");
  assert.equal(starts[0].prompt, "@pi:halogen/test-model fix the flaky test", "the whole post is the prompt, as for other tag starts");
  assert.equal(starts[0].place, "folder");
  assert.equal(starts[0].project, "demo");
  assert.deepEqual(systemNotes(fake, ALL), [], "a start that reached the runner posts no refusal");
});

test("a bare @pi tag start goes to the runner with no model", async (t) => {
  const { fake, env, cfg } = await world(t);
  const starts = [];
  const ui = createUi({
    cfg, env, models: async () => ({ pi: ["halogen/test-model"] }),
    runner: () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: "pi#52ac1bb835c92ab4" } }; } }),
  });
  t.after(() => ui.close());

  const sent = await sender(ui)("all", "@pi hello");
  assert.match(sent.detail, /@pi starting a new session/);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].harness, "pi");
  assert.equal(starts[0].model, undefined, "a bare tag names no model");
  assert.deepEqual(systemNotes(fake, ALL), []);
});

test("a composer pi start with code mode on still goes to the runner", async (t) => {
  const { env, cfg } = await world(t);
  const starts = [];
  const ui = createUi({
    cfg, env, runnerStarts: true, models: async () => ({ pi: ["halogen/test-model"] }),
    runner: () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: "pi#52ac1bb835c92ab4" } }; } }),
  });
  t.after(() => ui.close());
  const response = await ui.handle(new Request(`${base}/api/start`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ project: "demo", harness: "pi", prompt: "triage the queue", codeMode: true, model: "halogen/test-model" }),
  }), "start");
  assert.equal(response.status, 201);
  assert.equal(starts.length, 1, "pi has no CLI start: code mode does not keep it off the runner");
  assert.equal(starts[0].harness, "pi");
  assert.equal(starts[0].model, "halogen/test-model");
});

test("an @pi tag start with the runner down refuses with a system note", async (t) => {
  const { fake, env, cfg } = await world(t);
  const ui = createUi({
    cfg, env, models: async () => ({ pi: ["halogen/test-model"] }),
    runner: () => ({ start: async () => { throw new Error("socket refused"); } }),
  });
  t.after(() => ui.close());

  const sent = await sender(ui)("all", "@pi hello");
  assert.match(sent.detail, /@pi:?\s|@pi /, "the per-message note stays");
  const [note, ...more] = systemNotes(fake, ALL);
  assert.equal(more.length, 0);
  assert.equal(note.body, "@pi did not start: the session runner is unavailable.");
});
