// An open decision stays listed until it is answered, withdrawn by its asker, or its task is done: neither the number of
// later events on the channel, a UI restart, nor the asker's session ending while its task is open drops it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { broadcastTopic, inboxTopic, loadProjects } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { statePath } from "../lib/store.ts";
import { addTask, ownTask, setTaskField, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { HISTORY_LIMIT } from "../web/server/hub.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere as waitForState } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "aabbccddeeff0011";
const OTHER = "1111222233334444";
const CARD = "dddddddddddd";
const TEXT = "eeeeeeeeeeee";
const TOPIC = broadcastTopic("demo");
const CODEX_INBOX = inboxTopic("demo", "codex");

async function setup(t, { fake, home } = {}) {
  if (!fake) {
    fake = await startFakeNtfy();
    t.after(() => fake.close());
  }
  if (!home) {
    home = tempDir({ after }, "temmo-stays-listed-");
    mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
    mkdirSync(path.join(home, "project"));
    writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root: path.join(home, "project"), project: "demo", url: fake.url, peers: "claude,codex" }]));
  }
  const stateDir = path.join(home, "state");
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: stateDir };
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const cfg = { stateDir, project: "demo", peer: "claude", session: SESSION };
  const open = (...ids) => {
    const file = statePath(cfg).replace(/\.json$/, ".questions.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ open: ids.map(id => ({ id, important: false, askedAt: Date.now() })) }));
  };
  return { fake, home, env, cfg, open, ui, stateWhere: (query, check) => waitForState(ui, query, check, ctrl.signal) };
}

const nextSecond = () => new Promise(resolve => setTimeout(resolve, 1100));
const card = () => JSON.stringify({ v: 1, kind: "approval", from: "claude", session: SESSION, harness: "claude", id: CARD, tool: "ask_question",
  summary: "Which should I clean up?", expiresAt: 0, questions: [{ question: "Which should I clean up?", header: "", multiSelect: false,
    options: [{ label: "Containers" }, { label: "Sessions" }] }] });
const text = () => `Question from claude#${SESSION}\n\nShip it?\n\nReply in this topic: reply ${TEXT} YOUR ANSWER`;
// Another agent's broadcast chatter: it neither answers nor closes the asker's prompts.
const chatter = i => encodeEnvelope("msg", { from: "codex", session: OTHER, to: "all", ts: new Date().toISOString(), body: `Note ${i}` });
const ids = d => (d.decisions || []).map(item => item.key).sort();

test("open decisions stay listed after more than the event window of later channel events", async (t) => {
  const { fake, open, stateWhere } = await setup(t);
  open(CARD, TEXT);
  fake.inject(TOPIC, card());
  fake.inject(TOPIC, text());
  await stateWhere("view=home", d => d.decisions?.length === 2);
  for (let i = 0; i < HISTORY_LIMIT + 20; i++) fake.inject(TOPIC, chatter(i));
  // The project chat shows the last note once the UI has read every later event.
  const chat = await stateWhere("project=demo", d => (d.messages || []).some(m => m.body === `Note ${HISTORY_LIMIT + 19}`));
  assert.deepEqual(ids(chat), [CARD, TEXT].sort());
  assert.deepEqual(ids(await stateWhere("view=home", () => true)), [CARD, TEXT].sort());
});

test("a restarted UI still lists a decision older than the event window, and an answer still clears it", async (t) => {
  const first = await setup(t);
  first.open(CARD, TEXT);
  first.fake.inject(TOPIC, card());
  first.fake.inject(TOPIC, text());
  for (let i = 0; i < HISTORY_LIMIT + 20; i++) first.fake.inject(TOPIC, chatter(i));
  first.ui.close();
  const again = await setup(t, { fake: first.fake, home: first.home });
  const home = await again.stateWhere("view=home", d => d.decisions !== undefined);
  assert.deepEqual(ids(home), [CARD, TEXT].sort());
  again.fake.inject(TOPIC, `reply ${TEXT} yes`);
  await again.stateWhere("view=home", d => ids(d).join() === CARD);
});

test("an ended session's open question stays listed while its task is open, and leaves once the task is done", async (t) => {
  const { fake, env, open, cfg, stateWhere } = await setup(t);
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "alpha", title: "Alpha" }, 1);
  ownTask(doc, "alpha", `claude#${SESSION}`, 2);
  writeStore(taskStoreFile("demo", env), doc);
  open(CARD);
  fake.inject(TOPIC, card());
  await stateWhere("view=home", d => d.decisions?.length === 1);
  await nextSecond();
  fake.inject(CODEX_INBOX, encodeEnvelope("msg", { from: "claude", session: SESSION, to: "codex", ts: new Date().toISOString(), body: "Handing over." }));
  writeOwned(cfg, { label: SESSION, address: `claude#${SESSION}`, status: "ended" });
  fake.inject(CODEX_INBOX, encodeEnvelope("msg", { from: "codex", session: OTHER, to: "claude", ts: new Date().toISOString(), body: "Got it." }));
  await nextSecond();
  const home = await stateWhere("view=home", d => d.decisions !== undefined);
  assert.deepEqual(ids(home), [CARD]);
  assert.equal(home.decisions[0].task?.id, "alpha");
  setTaskField(doc, "alpha", "status", "done", 3);
  writeStore(taskStoreFile("demo", env), doc);
  fake.inject(CODEX_INBOX, encodeEnvelope("msg", { from: "codex", session: OTHER, to: "claude", ts: new Date().toISOString(), body: "Done." }));
  await stateWhere("view=home", d => d.decisions?.length === 0);
});
