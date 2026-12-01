import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { lessonKey, lessonsDir, readLessons, reinforceLessons, storeLessons } from "../lib/lessons.ts";
import { PROMOTE_AT, promoteLessons, reflectCli, reflectSweep } from "../lib/reflect.ts";
import { openTasks } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

function fakeEnv(t, defaults = {}) {
  const root = tempDir(t, "promote-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), AI_COLLAB_STATE_DIR: join(root, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([{ root: join(root, "proj"), project: "proj" }]));
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "defaults.json"), JSON.stringify(defaults));
  return env;
}

function libraryWith(env, seenTimes) {
  const dir = lessonsDir(env.AI_COLLAB_STATE_DIR, "proj", "claude");
  storeLessons(dir, "claude", [
    { cue: "pushing work", lesson: "Push the branch; a hook refuses main.", evidence: "push to main refused", at: 1_000 },
    { cue: "running python tests", lesson: "Use uv run pytest.", evidence: "bare pytest missing", at: 2_000 },
  ]);
  for (let i = 1; i < seenTimes; i++) reinforceLessons(dir, "claude", [{ key: lessonKey("Push the branch; a hook refuses main."), evidence: `refused again ${i}` }], { now: () => 3_000 + i });
  return dir;
}

test(`a lesson seen in ${PROMOTE_AT} sessions is proposed once as a task, with its evidence`, async (t) => {
  const env = fakeEnv(t);
  const dir = libraryWith(env, PROMOTE_AT);
  const lines = [];
  assert.equal(await promoteLessons({ env, stateDir: env.AI_COLLAB_STATE_DIR, log: (l) => lines.push(l), now: () => 9_000 }), 1);
  const tasks = openTasks("proj", env).list();
  assert.equal(tasks.length, 1);
  const [task] = tasks;
  assert.equal(task.title, "Fold a recurring claude lesson into the harness: pushing work");
  assert.equal(task.priority, "P2");
  assert.match(task.detail, /^Seen in 3 claude sessions, last on 1970-01-01\. \| When pushing work: Push the branch; a hook refuses main\. \| Evidence: push to main refused \| Also: refused again 1 \| Also: refused again 2 \| Each session /);
  const pushed = readLessons(dir).find((l) => l.cue === "pushing work");
  assert.equal(pushed.promoted, task.id);
  assert.match(readFileSync(join(dir, "EXPERIENCE.md"), "utf8"), new RegExp(`proposed for the harness\\*\\*: task ${task.id}`));
  assert.match(lines.join("\n"), new RegExp(`proj claude lesson proposed as task ${task.id}`));

  assert.equal(await promoteLessons({ env, stateDir: env.AI_COLLAB_STATE_DIR }), 0, "already proposed");
  assert.equal(openTasks("proj", env).list().length, 1);

  const out = [];
  await reflectCli({ cfg: { stateDir: env.AI_COLLAB_STATE_DIR, project: "proj" }, words: ["show", "claude"], out: { write: (s) => out.push(s) }, err: { write: () => {} }, env });
  assert.match(out.join(""), new RegExp(`Seen: 3 sessions; proposed for the harness as task ${task.id}`));
});

test("a proposal cut before its mark reuses the task already on the board", async (t) => {
  const env = fakeEnv(t);
  const dir = libraryWith(env, PROMOTE_AT);
  await promoteLessons({ env, stateDir: env.AI_COLLAB_STATE_DIR });
  const [task] = openTasks("proj", env).list();
  const lessons = JSON.parse(readFileSync(join(dir, "lessons.json"), "utf8")).map(({ promoted: _drop, ...rest }) => rest);
  writeFileSync(join(dir, "lessons.json"), JSON.stringify(lessons));
  assert.equal(await promoteLessons({ env, stateDir: env.AI_COLLAB_STATE_DIR }), 1);
  assert.deepEqual(openTasks("proj", env).list().map((x) => x.id), [task.id]);
});

test("fewer sessions, or promoteLessons false, propose nothing; the sweep runs the proposals", async (t) => {
  const env = fakeEnv(t);
  libraryWith(env, PROMOTE_AT - 1);
  assert.equal(await promoteLessons({ env, stateDir: env.AI_COLLAB_STATE_DIR }), 0);
  const off = fakeEnv(t, { promoteLessons: false });
  libraryWith(off, PROMOTE_AT);
  assert.equal(await promoteLessons({ env: off, stateDir: off.AI_COLLAB_STATE_DIR }), 0);
  assert.equal(await promoteLessons({ env: { ...off, AI_COLLAB_PROMOTE: "on" }, stateDir: off.AI_COLLAB_STATE_DIR }), 1, "the env overrides defaults.json");

  const swept = fakeEnv(t);
  libraryWith(swept, PROMOTE_AT);
  assert.deepEqual(await reflectSweep({ env: swept, run: async () => ({ code: 1, stdout: "", stderr: "" }) }), { reflected: 0, stored: 0, failed: 0 });
  assert.equal(openTasks("proj", swept).list().length, 1);
});
