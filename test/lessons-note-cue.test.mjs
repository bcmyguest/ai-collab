import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonsDir, lessonsNote, storeLessons } from "../lib/lessons.ts";
import { tempDir } from "./helpers/tmp.mjs";

// Entries stored before cues existed restated hook rules and named no situation; they must not ride in every first prompt.
test("the start note carries cued lessons only; a cue-less entry stays in the library", (t) => {
  const sd = tempDir(t, "lessons-note-cue-");
  const dir = lessonsDir(sd, "proj", "claude");
  storeLessons(dir, "claude", [
    { lesson: "Do not restart ai-collab services.", evidence: "a hook blocked a restart", at: 1000 },
    { cue: "a browser test checks UI text", lesson: "rebuild the bundle first", evidence: "stale label until npm run build", at: 2000 },
  ]);
  const note = lessonsNote(sd, "proj", "claude", {});
  assert.match(note, /- When a browser test checks UI text: rebuild the bundle first/);
  assert.ok(!note.includes("restart ai-collab services"));
  storeLessons(lessonsDir(sd, "proj", "codex"), "codex", [{ lesson: "only a cue-less lesson", evidence: "e" }]);
  assert.equal(lessonsNote(sd, "proj", "codex", {}), "", "no cued lesson, no note");
});
