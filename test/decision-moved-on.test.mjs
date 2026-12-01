// A question or approval the agent moved past is no longer a decision: the prompt was answered elsewhere (its terminal),
// and no reply or end reaches the bus. Only a later post by the same sender clears it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { broadcastTopic, inboxTopic, loadProjects } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere as waitForState } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";
const SESSION = "aabbccddeeff0011";
const OTHER = "1111222233334444";
const QUESTION = "cccccccccccc";
const PERMISSION = "aaaaaaaaaaaa";
const TOPIC = broadcastTopic("demo");
const CLAUDE_INBOX = inboxTopic("demo", "claude");
const CODEX_INBOX = inboxTopic("demo", "codex");

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-moved-on-");
  const root = path.join(home, "project");
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  mkdirSync(root);
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo", url: fake.url, peers: "claude,codex" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), AI_COLLAB_STATE_DIR: path.join(home, "state") };
  const projects = loadProjects(env, { host: "operator" });
  const ui = createUi({ projects, env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  return { fake, stateWhere: (query, check) => waitForState(ui, query, check, ctrl.signal) };
}

// Posts are stamped in whole seconds, so a later post must land in a later second than the prompt it follows.
const nextSecond = () => new Promise(resolve => setTimeout(resolve, 1100));
const question = () => `Question from claude#${SESSION}\n\nShip it?\n\nReply in this topic: reply ${QUESTION} YOUR ANSWER`;
const approval = () => JSON.stringify({ v: 1, kind: "approval", from: "claude", session: SESSION, harness: "claude", id: PERMISSION, tool: "Bash", summary: "git push", expiresAt: Date.now() + 600_000 });
const post = (from, session, body) => encodeEnvelope("msg", { from, session, to: "operator", operatorThread: true, ts: new Date().toISOString(), body });

test("a question clears once its agent posts again, and a terminal answer leaves no decision", async (t) => {
  const { fake, stateWhere } = await setup(t);
  fake.inject(TOPIC, question());
  await stateWhere("view=home", d => d.decisions?.length === 1);
  await nextSecond();
  fake.inject(CLAUDE_INBOX, post("claude", SESSION, "Shipped."));
  await stateWhere("view=home", d => d.decisions?.length === 0);
});

test("an approval clears once its agent posts again", async (t) => {
  const { fake, stateWhere } = await setup(t);
  fake.inject(TOPIC, approval());
  await stateWhere("view=home", d => d.decisions?.length === 1);
  await nextSecond();
  fake.inject(CLAUDE_INBOX, post("claude", SESSION, "Moving on."));
  await stateWhere("view=home", d => d.decisions?.length === 0);
});

test("a post from another agent, or one sent before the question, does not clear it", async (t) => {
  const { fake, stateWhere } = await setup(t);
  fake.inject(CLAUDE_INBOX, post("claude", SESSION, "Before the question."));
  await nextSecond();
  fake.inject(CODEX_INBOX, post("codex", OTHER, "Not the asker."));
  fake.inject(TOPIC, question());
  const home = await stateWhere("view=home", d => d.decisions?.length === 1);
  assert.deepEqual(home.decisions.map(d => d.from), [`claude#${SESSION}`]);
});
