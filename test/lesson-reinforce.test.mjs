import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { LESSONS_CAP, lessonKey, lessonsDir, lessonsNote, readLessons, reinforceLessons, storeLessons } from "../lib/lessons.ts";
import { buildReflectPrompt, parseReflectReply, reflectSession } from "../lib/reflect.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NATIVE = "11111111-2222-3333-4444-555555555555";
const CWD = "/home/tester/proj";

function claudeEnv(t) {
  const root = tempDir(t, "reinforce-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), AI_COLLAB_STATE_DIR: join(root, "state"), CLAUDE_CONFIG_DIR: join(root, "claude") };
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", CWD.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${NATIVE}.jsonl`), [
    { type: "user", message: { role: "user", content: "run the tests" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "pytest is missing; uv run pytest passed." }] } },
  ].map((l) => JSON.stringify(l)).join("\n"));
  return env;
}

test("a repeat of a stored lesson reinforces it: seen count, newest evidence, EXPERIENCE.md line", (t) => {
  const dir = lessonsDir(tempDir(t, "reinforce-"), "proj", "claude");
  storeLessons(dir, "claude", [{ cue: "running tests", lesson: "Use uv run pytest.", evidence: "bare pytest missing" }], { now: () => 1000 });
  assert.deepEqual(storeLessons(dir, "claude", [{ cue: "tests", lesson: "use UV run pytest", evidence: "pytest not found again" }], { now: () => 5000 }), { added: 0, total: 1 });
  assert.deepEqual(reinforceLessons(dir, "claude", [{ key: lessonKey("Use uv run pytest."), evidence: "third session" }, { key: "gone", evidence: "x" }], { now: () => 9000 }), { reinforced: 1 });
  const [lesson] = readLessons(dir);
  assert.deepEqual([lesson.seen, lesson.lastAt, lesson.also, lesson.at], [3, 9000, ["pytest not found again", "third session"], 1000]);
  assert.match(readFileSync(join(dir, "EXPERIENCE.md"), "utf8"), /\*\*seen\*\*: 3 sessions, last 1970-01-01\n- \*\*also\*\*: pytest not found again\n- \*\*also\*\*: third session/);
});

test("the cap keeps a lesson sessions keep showing, and the start note ranks it first", (t) => {
  const sd = tempDir(t, "reinforce-");
  const dir = lessonsDir(sd, "proj", "claude");
  storeLessons(dir, "claude", [{ cue: "pushing", lesson: "push the branch, never main", evidence: "push refused" }], { now: () => 1 });
  const many = Array.from({ length: LESSONS_CAP }, (_, i) => ({ cue: `situation ${i}`, lesson: `lesson ${i}`, evidence: `seen ${i}`, at: 100 + i }));
  storeLessons(dir, "claude", many.slice(0, 10));
  reinforceLessons(dir, "claude", [{ key: lessonKey("push the branch, never main"), evidence: "refused again" }], { now: () => 1_000 });
  storeLessons(dir, "claude", many.slice(10));
  const kept = readLessons(dir);
  assert.equal(kept.length, LESSONS_CAP);
  assert.ok(kept.some((l) => l.lesson === "push the branch, never main"), "reinforced at 1000, it outlives entries learned at 100+");
  assert.ok(!kept.some((l) => l.lesson === "lesson 0"), "the least recently seen entry is dropped");
  assert.match(lessonsNote(sd, "proj", "claude", {}), /<ai-collab-lessons>\n[^\n]+\n- When pushing: push the branch, never main\n/);
});

test("the brief lists the library and the reply's reinforcements reach the stored lesson", async (t) => {
  const env = claudeEnv(t);
  const sd = env.AI_COLLAB_STATE_DIR;
  const dir = lessonsDir(sd, "proj", "claude");
  storeLessons(dir, "claude", [
    { cue: "pushing work", lesson: "push the branch, never main", evidence: "push refused", at: 10 },
    { cue: "running python tests", lesson: "use uv run pytest", evidence: "bare pytest missing", at: 20 },
  ]);
  let prompt = "";
  const run = async (_file, args) => {
    prompt = args.at(-1);
    return { code: 0, stdout: JSON.stringify([{ reinforces: 1, evidence: "pytest missing, uv run pytest passed" }, { reinforces: 7, evidence: "no such entry" }, { reinforces: 2 }]), stderr: "" };
  };
  const outcome = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: sd, env, now: () => 50, run });
  assert.deepEqual(outcome, { status: "reinforced", added: 0, reinforced: 1 });
  assert.match(prompt, /The library already holds these entries:\n1\. When running python tests: use uv run pytest\n2\. When pushing work: push the branch, never main\n/);
  const byLesson = Object.fromEntries(readLessons(dir).map((l) => [l.lesson, l]));
  assert.equal(byLesson["use uv run pytest"].seen, 2);
  assert.equal(byLesson["push the branch, never main"].seen, undefined);
});

test("the parser keeps new entries and numbered reinforcements apart; a reinforcement needs evidence", () => {
  const reply = JSON.stringify([{ cue: "c", lesson: "l", evidence: "e" }, { reinforces: 2, evidence: "again" }, { reinforces: 3, evidence: " " }, { reinforces: "1", evidence: "x" }]);
  const { lessons, reinforces } = parseReflectReply(reply);
  assert.deepEqual(lessons.map((l) => l.lesson), ["l"]);
  assert.deepEqual(reinforces, [{ index: 2, evidence: "again" }]);
  assert.doesNotMatch(buildReflectPrompt({ project: "p", harness: "claude", digest: "d" }), /reinforces/, "no library, no reinforcement option");
});
