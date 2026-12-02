// Recurring "recurred" surface verdicts propose one revert-or-fix task (MemPro's recurring-failure diagnosis).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SURFACE_RECURRED_AT, promoteSurfaceVerdicts } from "../lib/reflect.ts";
import { logSurfaceEdit } from "../lib/harness-surface.ts";
import { openTasks } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

function fakeEnv(t) {
  const root = tempDir(t, "verdict-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), AI_COLLAB_STATE_DIR: join(root, "state") };
  const proj = join(root, "proj");
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([{ root: proj, project: "proj" }]));
  mkdirSync(join(proj, ".ai-collab"), { recursive: true });
  return { env, proj };
}

test(`a surface path with ${SURFACE_RECURRED_AT} recurred verdicts is proposed once; fresh verdicts count anew`, async (t) => {
  const { env, proj } = fakeEnv(t);
  logSurfaceEdit(proj, { t: 1, op: "write", path: "tool-guidance.md" });
  logSurfaceEdit(proj, { t: 2, op: "verdict", path: "tool-guidance.md", verdict: "helped", evidence: "used it" });
  assert.equal(await promoteSurfaceVerdicts({ env }), 0, "one recurred is not yet a pattern");
  logSurfaceEdit(proj, { t: 3, op: "verdict", path: "tool-guidance.md", verdict: "recurred", evidence: "flaked again" });
  assert.equal(await promoteSurfaceVerdicts({ env }), 0);
  logSurfaceEdit(proj, { t: 4, op: "verdict", path: "tool-guidance.md", verdict: "recurred", evidence: "flaked once more" });
  const lines = [];
  assert.equal(await promoteSurfaceVerdicts({ env, log: (l) => lines.push(l) }), 1);
  const [task] = openTasks("proj", env).list();
  assert.equal(task.title, "Surface edit keeps recurring: tool-guidance.md");
  assert.equal(task.priority, "P2");
  assert.match(task.detail, /flaked again/);
  assert.match(task.detail, /harness-surface restore tool-guidance\.md/);
  assert.match(lines.join("\n"), new RegExp(`proj surface tool-guidance\\.md proposed as task ${task.id}`));
  assert.equal(await promoteSurfaceVerdicts({ env }), 0, "the proposed line marks those verdicts spent");
  assert.equal(openTasks("proj", env).list().length, 1);
  logSurfaceEdit(proj, { t: 5, op: "verdict", path: "tool-guidance.md", verdict: "recurred", evidence: "third time" });
  assert.equal(await promoteSurfaceVerdicts({ env }), 0, "one fresh recurred is not yet a pattern");
  logSurfaceEdit(proj, { t: 6, op: "verdict", path: "tool-guidance.md", verdict: "recurred", evidence: "fourth time" });
  assert.equal(await promoteSurfaceVerdicts({ env }), 1, "a new pattern proposes again");
  assert.equal(openTasks("proj", env).list().length, 1, "the open task is reused, not doubled");
});

test("verdict promotion respects the promote switch", async (t) => {
  const { env, proj } = fakeEnv(t);
  env.AI_COLLAB_PROMOTE = "off";
  logSurfaceEdit(proj, { t: 1, op: "verdict", path: "memory/x.md", verdict: "recurred", evidence: "a" });
  logSurfaceEdit(proj, { t: 2, op: "verdict", path: "memory/x.md", verdict: "recurred", evidence: "b" });
  assert.equal(await promoteSurfaceVerdicts({ env }), 0);
  assert.equal(openTasks("proj", env).list().length, 0);
});
