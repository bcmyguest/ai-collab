// Harness² experience fields, the Cursor digest, the read-only reflector, and the start note (docs/harness-improvement.md).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { lessonsDir, lessonsNote, NOTE_MAX_CHARS, NOTE_TAG, storeLessons } from "../lib/lessons.ts";
import { cursorTranscriptFile, digestClaudeText, digestCursorText, parseReflectReply, reflectSession } from "../lib/reflect.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ID = "52746dce-a550-483c-8b4a-a6b8cef818c7";

function home(t, defaults) {
  const dir = tempDir(t, "harness2-");
  mkdirSync(join(dir, ".config", "ai-collab"), { recursive: true });
  if (defaults) writeFileSync(join(dir, ".config", "ai-collab", "defaults.json"), JSON.stringify(defaults));
  return { HOME: dir, XDG_CONFIG_HOME: join(dir, ".config"), AI_COLLAB_STATE_DIR: join(dir, "state") };
}

test("a reply keeps cue, lesson, evidence and confidence, and prose with brackets around the array does not break it", () => {
  const entry = { cue: "a browser test checks UI text", lesson: "rebuild the production bundle first", evidence: "the screenshot showed the old label until npm run build", confidence: "medium: one session" };
  const reply = `[thinking] I found one contrast.\n${JSON.stringify([entry])}\nThat is all [done].`;
  const { lessons } = parseReflectReply(reply);
  assert.equal(lessons.length, 1);
  assert.deepEqual({ ...lessons[0], at: 0 }, { ...entry, at: 0 });
  assert.deepEqual(parseReflectReply('[{"cue":"a [weird] cue","lesson":"l","evidence":"e ] here"}]').lessons.map(l => l.cue), ["a [weird] cue"]);
});

test("EXPERIENCE.md uses the cue as the heading and lists the fields", (t) => {
  const dir = lessonsDir(tempDir(t, "harness2-exp-"), "proj", "claude");
  storeLessons(dir, "claude", [{ cue: "pushing work", lesson: "push the branch, never main", evidence: "push to main was refused", confidence: "high" }], { now: () => 1000 });
  const text = readFileSync(join(dir, "EXPERIENCE.md"), "utf8");
  assert.match(text, /## pushing work\n\n- \*\*lesson\*\*: push the branch, never main\n- \*\*evidence\*\*: push to main was refused\n- \*\*confidence\*\*: high/);
});

test("the start note lists the newest lessons by cue, capped and tagged, and is off when switched off or empty", (t) => {
  const env = home(t);
  const sd = env.AI_COLLAB_STATE_DIR;
  assert.equal(lessonsNote(sd, "proj", "claude", env), "");
  const many = [];
  for (let i = 0; i < 30; i++) many.push({ cue: `when situation ${i} comes up`, lesson: `do thing ${i} ${"x".repeat(120)}`, evidence: `seen ${i}`, at: 1000 + i });
  storeLessons(lessonsDir(sd, "proj", "claude"), "claude", many);
  const note = lessonsNote(sd, "proj", "claude", env);
  assert.ok(note.startsWith(`\n\n<${NOTE_TAG}>`) && note.endsWith(`</${NOTE_TAG}>`));
  assert.ok(note.length <= NOTE_MAX_CHARS + 2);
  assert.match(note, /- When situation 29 comes up: do thing 29/, "newest first, and a leading 'when' is not doubled");
  assert.ok(!note.includes("situation 0 "), "older lessons fall off the cap");
  assert.equal(lessonsNote(sd, "proj", "codex", env), "", "each harness reads its own library");
  assert.equal(lessonsNote(sd, "proj", "claude", { ...env, AI_COLLAB_LESSONS: "off" }), "");
  assert.equal(lessonsNote(sd, "proj", "claude", home(t, { lessonsAtStart: false })), "");
});

test("the reflector never reads a start note back as the operator's words", () => {
  const note = `\n\n<${NOTE_TAG}>\n- When x: do y\n</${NOTE_TAG}>`;
  const claude = JSON.stringify({ type: "user", message: { role: "user", content: `fix the build${note}` } });
  const digest = digestClaudeText(claude);
  assert.match(digest, /operator: fix the build/);
  assert.ok(!digest.includes("do y"));
  const cursor = JSON.stringify({ role: "user", message: { content: [{ type: "text", text: `<timestamp>now</timestamp>\n<user_query>\nship it${note}\n</user_query>` }] } });
  assert.equal(digestCursorText(cursor), "operator: ship it");
});

test("a Cursor session's transcript is found by id and digested: the typed query, not the injected context", (t) => {
  const env = home(t);
  const cwd = "/work/my.repo/wt";
  const dir = join(env.HOME, ".cursor", "projects", "work-my-repo-wt", "agent-transcripts", ID);
  mkdirSync(dir, { recursive: true });
  const lines = [
    { role: "user", message: { content: [{ type: "text", text: "<timestamp>Mon</timestamp>\n<system_reminder>be terse</system_reminder>\n<user_query>\nthe tests fail on main\n</user_query>" }] } },
    { role: "assistant", message: { content: [{ type: "text", text: "Rebuilt the bundle; the browser test passes now." }] } },
    { type: "turn_ended", status: "success" },
  ];
  writeFileSync(join(dir, `${ID}.jsonl`), lines.map(l => JSON.stringify(l)).join("\n"));
  const file = cursorTranscriptFile(ID, cwd, env);
  assert.equal(file, join(dir, `${ID}.jsonl`));
  assert.equal(cursorTranscriptFile(ID, "/elsewhere", env), file, "any project dir holding the id");
  const digest = digestCursorText(readFileSync(file, "utf8"));
  assert.match(digest, /^operator: the tests fail on main\nassistant: Rebuilt the bundle/);
  assert.ok(!digest.includes("be terse"));
});

test("a Cursor reflection runs in ask mode and stores the cue-backed lesson", async (t) => {
  const env = { ...home(t), AI_COLLAB_REFLECT_MODEL: "cursor:auto" };
  const dir = join(env.HOME, ".cursor", "projects", "w", "agent-transcripts", ID);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${ID}.jsonl`), JSON.stringify({ role: "user", message: { content: [{ type: "text", text: "<user_query>run the tests</user_query>" }] } }));
  let asked;
  const run = async (file, args) => {
    asked = [file, args];
    return { code: 0, stdout: JSON.stringify([{ cue: "running the tests", lesson: "use npm test", evidence: "operator asked twice" }, { lesson: "no cue", evidence: "e" }]), stderr: "" };
  };
  const result = await reflectSession({ project: "proj", harness: "cursor", nativeId: ID, cwd: "/w", stateDir: env.AI_COLLAB_STATE_DIR, env, run });
  assert.deepEqual(result, { status: "stored", added: 1 });
  assert.equal(asked[0], "cursor-agent");
  const mode = asked[1].indexOf("--mode");
  assert.ok(mode !== -1 && asked[1][mode + 1] === "ask");
  assert.match(asked[1].at(-1), /operator: run the tests/, "the brief stays the last argument");
});
