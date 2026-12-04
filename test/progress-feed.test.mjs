// Recent progress: the home stream with progress=1 lists agents' milestone posts across projects, newest first.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { runCli } from "../lib/cli.ts";
import { parseEnvelope } from "../lib/messaging.ts";
import { peerEnv } from "./helpers/env.mjs";
import { broadcastTopic, loadProjects } from "../lib/config.ts";
import { parseSelection, selectionHash } from "../web/lib/selection.js";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere as waitForState } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "aabbccddeeff0011";
const OTHER = "1111222233334444";
const TOPIC = broadcastTopic("demo");

const post = (fields, body) => encodeEnvelope("msg", { to: "all", ts: new Date().toISOString(), body, ...fields });
const nextSecond = () => new Promise(resolve => setTimeout(resolve, 1100));

test("progress=1 on the home stream lists milestone posts newest first and leaves out other chat posts", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-progress-");
  const root = path.join(home, "project");
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), AI_COLLAB_STATE_DIR: path.join(home, "state") };
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const stateWhere = (query, check) => waitForState(ui, query, check, ctrl.signal);

  fake.inject(TOPIC, post({ from: "claude", session: SESSION, progress: true, priority: "fyi" }, "Tests pass."));
  fake.inject(TOPIC, post({ from: "codex", session: OTHER }, "An answer to the operator, not a milestone."));
  fake.inject(TOPIC, post({ from: "operator" }, "Operator broadcast."));
  await nextSecond();
  // A note posted as fyi before the progress flag existed still counts.
  fake.inject(TOPIC, post({ from: "codex", session: OTHER, priority: "fyi" }, "PR opened."));

  const state = await stateWhere("view=home&progress=1", d => d.progress?.length === 2);
  assert.deepEqual(state.progress.map(item => [item.from, item.body, item.project]),
    [[`codex#${OTHER}`, "PR opened.", "demo"], [`claude#${SESSION}`, "Tests pass.", "demo"]]);
  assert.ok(state.progress.every(item => Number.isFinite(item.time) && item.id));

  const plain = await stateWhere("view=home", d => d.ready !== false);
  assert.equal(plain.progress, undefined, "Home without progress=1 skips the scan");
});

test("the progress level is a hash of its own", () => {
  assert.equal(selectionHash({ level: "progress" }), "progress");
  assert.equal(parseSelection("progress").level, "progress");
});

test("send --progress marks the post as a milestone, whatever its priority", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice" });
  const io = { env, stdout: { write: () => {} }, stderr: { write: () => {} }, readStdin: async () => "" };
  const posted = marker => fake.state.publishes.map(p => parseEnvelope(String(p.message))).find(m => m?.body?.includes(marker));
  assert.equal(await runCli(["send", "all", "step done [fyi]", "--progress"], io), 0);
  assert.equal(posted("[fyi]")?.progress, true);
  assert.equal(await runCli(["send", "all", "step done [normal]", "--progress", "--priority", "normal"], io), 0);
  assert.equal(posted("[normal]")?.progress, true);
  assert.equal(await runCli(["send", "all", "an answer [plain]"], io), 0);
  assert.equal(posted("[plain]")?.progress, undefined);
});
