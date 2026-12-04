// An ask_question the asker still lists as open stays a decision after the asker posts again; an answer, a skip or an
// ended runner session clears it. The moved-on rule (decision-moved-on.test.mjs) still clears prompts the asker does not list.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { broadcastTopic, inboxTopic, loadProjects } from "../lib/config.ts";
import { approvalEnd } from "../lib/operator.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { statePath } from "../lib/store.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere as waitForState } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const SESSION = "aabbccddeeff0011";
const CARD = "dddddddddddd";
const TEXT = "eeeeeeeeeeee";
const TOPIC = broadcastTopic("demo");
const CLAUDE_INBOX = inboxTopic("demo", "claude");
const CODEX_INBOX = inboxTopic("demo", "codex");

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-still-asked-");
  const root = path.join(home, "project");
  const stateDir = path.join(home, "state");
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), AI_COLLAB_STATE_DIR: stateDir };
  const projects = loadProjects(env, { host: "operator" });
  const ui = createUi({ projects, env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const cfg = { stateDir, project: "demo", peer: "claude", session: SESSION };
  // The asker's open-question list, as askQuestion in lib/questions.ts records it.
  const open = (...ids) => {
    const file = statePath(cfg).replace(/\.json$/, ".questions.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ open: ids.map(id => ({ id, important: false, askedAt: Date.now() })) }));
  };
  return { fake, open, cfg, stateWhere: (query, check) => waitForState(ui, query, check, ctrl.signal) };
}

// Posts are stamped in whole seconds, so a later post must land in a later second than the prompt it follows.
const nextSecond = () => new Promise(resolve => setTimeout(resolve, 1100));
const card = () => JSON.stringify({ v: 1, kind: "approval", from: "claude", session: SESSION, harness: "claude", id: CARD, tool: "ask_question",
  summary: "Which should I clean up?", expiresAt: 0, questions: [{ question: "Which should I clean up?", header: "", multiSelect: true,
    options: [{ label: "Containers" }, { label: "Sessions" }, { label: "Neither" }] }] });
const text = () => `Question from claude#${SESSION}\n\nShip it?\n\nReply in this topic: reply ${TEXT} YOUR ANSWER`;
const peerPost = body => encodeEnvelope("msg", { from: "claude", session: SESSION, to: "codex", ts: new Date().toISOString(), body });
const ids = d => (d.decisions || []).map(item => item.key).sort();

test("an open ask_question card and text question stay in Decisions while the asker posts elsewhere", async (t) => {
  const { fake, open, stateWhere } = await setup(t);
  open(CARD, TEXT);
  fake.inject(TOPIC, card());
  fake.inject(TOPIC, text());
  await stateWhere("view=home", d => d.decisions?.length === 2);
  await nextSecond();
  fake.inject(CODEX_INBOX, peerPost("Pushed the branch."));
  fake.inject(CLAUDE_INBOX, encodeEnvelope("msg", { from: "claude", session: SESSION, to: "operator", operatorThread: true, ts: new Date().toISOString(), body: "Milestone." }));
  await nextSecond();
  const home = await stateWhere("view=home", () => true);
  assert.deepEqual(ids(home), [CARD, TEXT].sort());
});

test("an answered or skipped question leaves Decisions", async (t) => {
  const { fake, open, stateWhere } = await setup(t);
  open(CARD, TEXT);
  fake.inject(TOPIC, card());
  fake.inject(TOPIC, text());
  await stateWhere("view=home", d => d.decisions?.length === 2);
  fake.inject(TOPIC, `reply ${TEXT} yes`);
  await stateWhere("view=home", d => ids(d).join() === CARD);
  fake.inject(TOPIC, approvalEnd({ peer: "operator", wire: "json" }, CARD, "skipped"));
  await stateWhere("view=home", d => d.decisions?.length === 0);
});

test("a question the asker no longer lists, or whose runner session ended, clears once the asker posts again", async (t) => {
  const { fake, open, cfg, stateWhere } = await setup(t);
  open(CARD);
  fake.inject(TOPIC, card());
  fake.inject(TOPIC, text());
  await stateWhere("view=home", d => d.decisions?.length === 2);
  await nextSecond();
  fake.inject(CODEX_INBOX, peerPost("Moving on."));
  await stateWhere("view=home", d => ids(d).join() === CARD);
  writeOwned(cfg, { label: SESSION, address: `claude#${SESSION}`, status: "ended" });
  // Any new event rebuilds the state, which rereads the owned record.
  fake.inject(CODEX_INBOX, peerPost("Done."));
  await stateWhere("view=home", d => d.decisions?.length === 0);
});
