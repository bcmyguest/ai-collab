import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cleanLesson, lessonsDir, readLessons, renderExperience, storeLessons, LESSONS_CAP } from "../lib/lessons.ts";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "lessons-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a lesson without an observation is dropped; stored lessons are trimmed and dated", (t) => {
  assert.equal(cleanLesson({ lesson: "always run the tests", evidence: "" }), null);
  assert.equal(cleanLesson({ lesson: "", evidence: "the operator repeated it twice" }), null);
  assert.equal(cleanLesson(null), null);
  const lesson = cleanLesson({ lesson: "  use   uv run pytest  ", evidence: " bare pytest failed twice " });
  assert.equal(lesson.lesson, "use uv run pytest");
  assert.equal(lesson.evidence, "bare pytest failed twice");
  assert.ok(Number.isSafeInteger(lesson.at) && lesson.at > 0);
});

test("storeLessons dedupes folded repeats, caps at the newest entries, and rewrites EXPERIENCE.md", (t) => {
  const dir = lessonsDir(tempDir(t), "proj", "claude");
  const first = storeLessons(dir, "claude", [
    { lesson: "Run uv run pytest, not bare pytest.", evidence: "bare pytest failed: module not found" },
    { lesson: "no evidence here", evidence: "" },
  ], { now: () => 1000 });
  assert.deepEqual(first, { added: 1, total: 1 });
  const again = storeLessons(dir, "claude", [
    { lesson: "run  UV RUN PYTEST, NOT BARE PYTEST.", evidence: "repeat of the same rule" },
    { lesson: "Push the branch, never main.", evidence: "push to main was refused" },
  ], { now: () => 2000 });
  assert.deepEqual(again, { added: 1, total: 2 });
  const lessons = readLessons(dir);
  assert.equal(lessons.length, 2);
  assert.equal(lessons[0].lesson, "Run uv run pytest, not bare pytest.");
  const experience = readFileSync(join(dir, "EXPERIENCE.md"), "utf8");
  assert.match(experience, /Harness experience: claude/);
  assert.match(experience, /\*\*evidence\*\*: push to main was refused/);
  assert.ok(!experience.includes("no evidence here"));

  const many = [];
  for (let i = 0; i < LESSONS_CAP + 5; i++) many.push({ lesson: `lesson ${i}`, evidence: `observation ${i}` });
  storeLessons(dir, "claude", many, { now: () => 3000 });
  const capped = readLessons(dir);
  assert.equal(capped.length, LESSONS_CAP);
  assert.equal(capped.at(-1).lesson, `lesson ${LESSONS_CAP + 4}`);
  assert.ok(!capped.some((l) => l.lesson === "lesson 0"));
});

test("readLessons is quiet about a missing or broken library; renderExperience says so", (t) => {
  const missing = join(tempDir(t), "none");
  assert.deepEqual(readLessons(missing), []);
  const broken = tempDir(t);
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, "lessons.json"), "{not json");
  assert.deepEqual(readLessons(broken), []);
  assert.match(renderExperience("codex", []), /No lessons yet/);
});
