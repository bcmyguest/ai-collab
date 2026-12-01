// Harness² editable surface: stubs, path safety, notes, and mid-session SYSTEM.md writes.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  ensureSurface,
  listSurface,
  normalizeSurfacePath,
  readSurfaceFile,
  surfaceAlwaysOnNote,
  surfaceNote,
  writeSurfaceFile,
} from "../lib/harness-surface.ts";

const tempDirs = [];
after(() => { for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true }); });

function tempState() {
  const stateDir = mkdtempSync(path.join(tmpdir(), "aic-surface-"));
  tempDirs.push(stateDir);
  return { stateDir, project: "demo" };
}

test("normalizeSurfacePath admits always-on, memory concepts, skills and scripts only", () => {
  assert.equal(normalizeSurfacePath("SYSTEM.md"), "SYSTEM.md");
  assert.equal(normalizeSurfacePath("memory/index.md"), "memory/index.md");
  assert.equal(normalizeSurfacePath("memory/db-choice.md"), "memory/db-choice.md");
  assert.equal(normalizeSurfacePath("memory/log.md"), "memory/log.md");
  assert.equal(normalizeSurfacePath("skills/foo/SKILL.md"), "skills/foo/SKILL.md");
  assert.equal(normalizeSurfacePath("scripts/bar.mjs"), "scripts/bar.mjs");
  assert.equal(normalizeSurfacePath("../SYSTEM.md"), null);
  assert.equal(normalizeSurfacePath("memory/Bad.md"), null);
  assert.equal(normalizeSurfacePath("memory/sub/deep.md"), null);
  assert.equal(normalizeSurfacePath("skills/Bad/SKILL.md"), null);
  assert.equal(normalizeSurfacePath("scripts/hi.py"), null);
});

test("ensureSurface writes stubs once and never overwrites edits", () => {
  const { stateDir, project } = tempState();
  const dir = ensureSurface(stateDir, project);
  const system = path.join(dir, "SYSTEM.md");
  assert.match(readFileSync(system, "utf8"), /c1:/);
  assert.match(readFileSync(path.join(dir, "memory/index.md"), "utf8"), /okf_version: "0.3"/);
  writeSurfaceFile(stateDir, project, "SYSTEM.md", "Be concise.\n");
  ensureSurface(stateDir, project);
  assert.equal(readFileSync(system, "utf8"), "Be concise.\n");
});

test("surfaceNote includes always-on content and skill/script indexes; stubs alone yield empty", () => {
  const { stateDir, project } = tempState();
  ensureSurface(stateDir, project);
  assert.equal(surfaceNote(stateDir, project), "");
  writeSurfaceFile(stateDir, project, "memory/index.md", '---\nokf_version: "0.3"\n---\n\n* [Worktrees](worktrees.md) - agent edits go in worktrees\n');
  writeSurfaceFile(stateDir, project, "memory/worktrees.md", "---\ntype: Convention\ntitle: Worktrees\ndescription: Agent edits go in worktrees\n---\nUse worktrees for agent edits.\n");
  writeSurfaceFile(stateDir, project, "skills/land/SKILL.md", "---\nname: land\ndescription: Land a branch onto main\n---\nDo it.\n");
  writeSurfaceFile(stateDir, project, "scripts/check.mjs", "// fail closed\nconsole.log(1)\n");
  const note = surfaceNote(stateDir, project);
  assert.match(note, /<ai-collab-harness>/);
  assert.match(note, /agent edits go in worktrees/);
  assert.match(note, /Worktrees \(memory\/worktrees\.md\)/);
  assert.match(note, /land: Land a branch/);
  assert.match(note, /check\.mjs: fail closed/);
});

test("memory concepts must be OKF: frontmatter with a non-empty type", () => {
  const { stateDir, project } = tempState();
  ensureSurface(stateDir, project);
  assert.match(writeSurfaceFile(stateDir, project, "memory/x.md", "just prose\n").error, /frontmatter/);
  assert.match(writeSurfaceFile(stateDir, project, "memory/x.md", "---\ntitle: X\n---\nbody\n").error, /type/);
  assert.match(writeSurfaceFile(stateDir, project, "memory/x.md", "---\ntype:\n---\nbody\n").error, /type/);
  const ok = writeSurfaceFile(stateDir, project, "memory/x.md", "---\ntype: Convention\ndescription: A fact\n---\nbody\n");
  assert.equal(ok.path, "memory/x.md");
  assert.deepEqual(listSurface(stateDir, project).memory, [{ path: "memory/x.md", title: "x", description: "A fact" }]);
});

test("surfaceAlwaysOnNote picks up SYSTEM.md for mid-session edits", () => {
  const { stateDir, project } = tempState();
  assert.equal(surfaceAlwaysOnNote(stateDir, project), "");
  writeSurfaceFile(stateDir, project, "SYSTEM.md", "Prefer small diffs.\n");
  const note = surfaceAlwaysOnNote(stateDir, project);
  assert.match(note, /Prefer small diffs/);
  assert.doesNotMatch(note, /## Skills/);
});

test("read and list refuse escapes; list reports empty always-on until filled", () => {
  const { stateDir, project } = tempState();
  assert.match(readSurfaceFile(stateDir, project, "nope.txt").error, /not on the harness surface/);
  const listed = listSurface(stateDir, project);
  assert.ok(listed.alwaysOn.every((f) => f.empty));
  writeSurfaceFile(stateDir, project, "tool-guidance.md", "Pass session on every MCP call.\n");
  assert.equal(listSurface(stateDir, project).alwaysOn.find((f) => f.path === "tool-guidance.md").empty, false);
});
