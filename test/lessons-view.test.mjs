import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { lessonKey, lessonsDir, reinforceLessons, storeLessons } from "../lib/lessons.ts";
import { createUi } from "../web/server/ui.ts";
import { cueLabel, lastSeen, librarySummary, seenLabel } from "../web/lib/lessons-view.js";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const base = "http://127.0.0.1:8795";

test("GET /api/lessons lists each harness's library, most-reinforced first, and refuses an unknown project", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "alice" }));
  const claude = lessonsDir(cfg.stateDir, cfg.project, "claude");
  storeLessons(claude, "claude", [
    { cue: "pushing work", lesson: "Push the branch; a hook refuses main.", evidence: "push to main refused", at: 1_000 },
    { cue: "running tests", lesson: "Use uv run pytest.", evidence: "bare pytest missing", at: 2_000 },
  ]);
  reinforceLessons(claude, "claude", [{ key: lessonKey("Push the branch; a hook refuses main."), evidence: "refused again" }], { now: () => 3_000 });
  storeLessons(lessonsDir(cfg.stateDir, cfg.project, "codex"), "codex", [{ cue: "editing", lesson: "Read the file first.", evidence: "stale edit", at: 1_500 }]);
  const ui = createUi({ cfg });
  t.after(() => ui.close());

  const response = await ui.lessons(new Request(`${base}/api/lessons?project=${cfg.project}`));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.project, cfg.project);
  assert.deepEqual(body.harnesses.map((h) => h.harness), ["claude", "codex"]);
  assert.deepEqual(body.harnesses[0].lessons.map((l) => [l.lesson, l.seen ?? 1]), [["Push the branch; a hook refuses main.", 2], ["Use uv run pytest.", 1]]);
  assert.deepEqual(body.harnesses[0].lessons[0].also, ["refused again"]);

  assert.equal((await ui.lessons(new Request(`${base}/api/lessons`))).status, 200, "no project means the default one");
  const unknown = await ui.lessons(new Request(`${base}/api/lessons?project=nope`));
  assert.ok(unknown.status >= 400 && unknown.status < 500);
});

test("a project with no lessons answers an empty library", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "alice" }));
  const ui = createUi({ cfg });
  t.after(() => ui.close());
  assert.deepEqual(await (await ui.lessons(new Request(`${base}/api/lessons?project=${cfg.project}`))).json(), { project: cfg.project, harnesses: [] });
});

test("the sheet's labels come from stored fields only", () => {
  assert.equal(cueLabel({ cue: "when the suite fails" }), "When the suite fails");
  assert.equal(cueLabel({ cue: "pushing work" }), "When pushing work");
  assert.equal(cueLabel({}), "Any session");
  assert.equal(seenLabel({}), "Seen in 1 session");
  assert.equal(seenLabel({ seen: 4 }), "Seen in 4 sessions");
  assert.equal(lastSeen({ at: 5, lastAt: 9 }), 9);
  assert.equal(lastSeen({ at: 5 }), 5);
  assert.deepEqual(librarySummary([{ lessons: [{ promoted: "t1" }, {}] }, { lessons: [{}] }]), { total: 3, proposed: 1 });
});
