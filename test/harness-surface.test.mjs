// Harness² editable surface at standard project paths: stubs, path safety, notes, memory_add.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  ensureSurface,
  listSurface,
  listSurfaceHistory,
  logSurfaceEdit,
  memoryAdd,
  memoryEdit,
  normalizeSurfacePath,
  readSurfaceFile,
  readSurfaceLog,
  recentSurfaceEdits,
  restoreSurfaceFile,
  surfaceAlwaysOnNote,
  surfaceNote,
  surfacePath,
  writeSurfaceFile,
} from "../lib/harness-surface.ts";

const tempDirs = [];
after(() => { for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true }); });

function tempRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "aic-surface-"));
  tempDirs.push(root);
  return root;
}

test("normalizeSurfacePath admits always-on, memory concepts, skills and scripts only", () => {
  assert.equal(normalizeSurfacePath("AGENTS.local.md"), "AGENTS.local.md");
  assert.equal(normalizeSurfacePath("memory/index.md"), "memory/index.md");
  assert.equal(normalizeSurfacePath("memory/db-choice.md"), "memory/db-choice.md");
  assert.equal(normalizeSurfacePath("memory/log.md"), "memory/log.md");
  assert.equal(normalizeSurfacePath("skills/foo/SKILL.md"), "skills/foo/SKILL.md");
  assert.equal(normalizeSurfacePath("scripts/bar.mjs"), "scripts/bar.mjs");
  assert.equal(normalizeSurfacePath("../AGENTS.local.md"), null);
  assert.equal(normalizeSurfacePath("memory/Bad.md"), null);
  assert.equal(normalizeSurfacePath("memory/sub/deep.md"), null);
  assert.equal(normalizeSurfacePath("skills/Bad/SKILL.md"), null);
  assert.equal(normalizeSurfacePath("scripts/hi.py"), null);
});

test("ensureSurface writes stubs at standard paths, once, and never overwrites edits", () => {
  const root = tempRoot();
  ensureSurface(root);
  const overlay = path.join(root, "AGENTS.local.md");
  assert.match(readFileSync(overlay, "utf8"), /c1:/);
  assert.match(readFileSync(path.join(root, ".ai-collab", "memory", "index.md"), "utf8"), /okf_version: "0.3"/);
  assert.ok(existsSync(path.join(root, ".agents", "skills", "README.md")));
  assert.ok(existsSync(path.join(root, ".ai-collab", "scripts", "README.md")));
  writeSurfaceFile(root, "AGENTS.local.md", "Be concise.\n");
  ensureSurface(root);
  assert.equal(readFileSync(overlay, "utf8"), "Be concise.\n");
});

test("surfaceNote includes always-on content and skill/script indexes; stubs alone yield empty", () => {
  const root = tempRoot();
  ensureSurface(root);
  assert.equal(surfaceNote(root), "");
  writeSurfaceFile(root, "memory/index.md", '---\nokf_version: "0.3"\n---\n\n* [Worktrees](worktrees.md) - agent edits go in worktrees\n');
  writeSurfaceFile(root, "memory/worktrees.md", "---\ntype: Convention\ntitle: Worktrees\ndescription: Agent edits go in worktrees\n---\nUse worktrees for agent edits.\n");
  writeSurfaceFile(root, "skills/land/SKILL.md", "---\nname: land\ndescription: Land a branch onto main\n---\nDo it.\n");
  writeSurfaceFile(root, "scripts/check.mjs", "// fail closed\nconsole.log(1)\n");
  const note = surfaceNote(root);
  assert.match(note, /<ai-collab-harness>/);
  assert.match(note, /agent edits go in worktrees/);
  assert.match(note, /Worktrees \(memory\/worktrees\.md\)/);
  assert.match(note, /land: Land a branch/);
  assert.match(note, /check\.mjs: fail closed/);
  assert.match(note, /memory_add/);
});

test("memory concepts must be OKF: frontmatter with a non-empty type", () => {
  const root = tempRoot();
  ensureSurface(root);
  assert.match(writeSurfaceFile(root, "memory/x.md", "just prose\n").error, /frontmatter/);
  assert.match(writeSurfaceFile(root, "memory/x.md", "---\ntitle: X\n---\nbody\n").error, /type/);
  assert.match(writeSurfaceFile(root, "memory/x.md", "---\ntype:\n---\nbody\n").error, /type/);
  const ok = writeSurfaceFile(root, "memory/x.md", "---\ntype: Convention\ndescription: A fact\n---\nbody\n");
  assert.equal(ok.path, "memory/x.md");
  assert.deepEqual(listSurface(root).memory, [{ path: "memory/x.md", title: "x", description: "A fact" }]);
});

test("memoryAdd files a concept with frontmatter and indexes it once", () => {
  const root = tempRoot();
  assert.match(memoryAdd(root, { name: "bad name", text: "x" }).error, /name/);
  assert.match(memoryAdd(root, { name: "ok", text: "  " }).error, /text/);
  const r = memoryAdd(root, { name: "bus-port", text: "The bus listens on 13306.\nRestart is gated.", type: "Fact", description: "Bus port" });
  assert.equal(r.path, "memory/bus-port.md");
  assert.equal(r.index, "updated");
  const body = readFileSync(surfacePath(root, "memory/bus-port.md"), "utf8");
  assert.match(body, /^---\ntype: Fact\ntitle: "bus port"\ndescription: "Bus port"\n---/);
  assert.match(readFileSync(surfacePath(root, "memory/index.md"), "utf8"), /\* \[bus port\]\(bus-port\.md\) - Bus port/);
  assert.equal(memoryAdd(root, { name: "bus-port", text: "dup" }).error, "memory/bus-port.md already exists; read and write it to change the fact");
  assert.equal(memoryAdd(root, { name: "bus-port", text: "x" }).index, undefined);
  assert.equal(listSurface(root).memory.length, 1);
});

test("memoryEdit changes body and fields in place and refreshes the index line", () => {
  const root = tempRoot();
  assert.match(memoryEdit(root, { name: "nope", text: "x" }).error, /not found/);
  memoryAdd(root, { name: "bus-port", text: "The bus listens on 13306.", description: "Bus port" });
  const r = memoryEdit(root, { name: "bus-port", text: "The bus listens on 13307.", title: "Bus port v2" });
  assert.equal(r.path, "memory/bus-port.md");
  assert.equal(r.index, "updated");
  const body = readFileSync(surfacePath(root, "memory/bus-port.md"), "utf8");
  assert.match(body, /^---\ntype: Note\ntitle: "Bus port v2"\ndescription: "Bus port"\n---/);
  assert.match(body, /13307/);
  const index = readFileSync(surfacePath(root, "memory/index.md"), "utf8");
  assert.match(index, /\* \[Bus port v2\]\(bus-port\.md\) - Bus port/);
  assert.equal(index.match(/\(bus-port\.md\)/g).length, 1);
  assert.equal(memoryEdit(root, { name: "bus-port", description: "Bus port" }).index, "unchanged");
});

test("surfaceAlwaysOnNote picks up AGENTS.local.md for mid-session edits", () => {
  const root = tempRoot();
  assert.equal(surfaceAlwaysOnNote(root), "");
  writeSurfaceFile(root, "AGENTS.local.md", "Prefer small diffs.\n");
  const note = surfaceAlwaysOnNote(root);
  assert.match(note, /Prefer small diffs/);
  assert.doesNotMatch(note, /## Skills/);
});

test("read and list refuse escapes; list reports empty always-on until filled", () => {
  const root = tempRoot();
  assert.match(readSurfaceFile(root, "nope.txt").error, /not on the harness surface/);
  ensureSurface(root);
  const listed = listSurface(root);
  assert.ok(listed.alwaysOn.every((f) => f.empty));
  writeSurfaceFile(root, "tool-guidance.md", "Pass session on every MCP call.\n");
  assert.equal(listSurface(root).alwaysOn.find((f) => f.path === "tool-guidance.md").empty, false);
});

test("ensureSurface writes the default .gitignore once and never overwrites it", () => {
  const root = tempRoot();
  ensureSurface(root);
  const file = path.join(root, ".ai-collab", ".gitignore");
  const gi = readFileSync(file, "utf8");
  assert.match(gi, /^\.history\/$/m);
  assert.match(gi, /^surface-log\.jsonl$/m);
  writeFileSync(file, "mine\n");
  ensureSurface(root);
  assert.equal(readFileSync(file, "utf8"), "mine\n");
});

test("writes archive the previous body and log the edit; restore puts a version back", () => {
  const root = tempRoot();
  writeSurfaceFile(root, "tool-guidance.md", "first rule\n", { by: "opencode#abc" });
  writeSurfaceFile(root, "tool-guidance.md", "second rule\n");
  const hist = listSurfaceHistory(root, "tool-guidance.md");
  assert.equal(hist.versions.length, 1, "the stub body is not archived, the real one is");
  const log = readSurfaceLog(root);
  assert.deepEqual(log.map((e) => e.op), ["write", "write"]);
  assert.equal(log[0].by, "opencode#abc");
  const restored = restoreSurfaceFile(root, "tool-guidance.md", hist.versions[0].id);
  assert.equal(restored.path, "tool-guidance.md");
  assert.equal(readSurfaceFile(root, "tool-guidance.md").content, "first rule\n");
  const after = readSurfaceLog(root);
  assert.equal(after.at(-1).op, "restore");
  assert.match(after.at(-1).note, /restored from/);
  assert.equal(listSurfaceHistory(root, "tool-guidance.md").versions.length, 2, "the pre-restore body is archived too");
  assert.ok("error" in restoreSurfaceFile(root, "tool-guidance.md", "9999999999999-000.md"));
});

test("memory_add and memory_edit record the edit log; edit archives the concept", () => {
  const root = tempRoot();
  memoryAdd(root, { name: "fact-one", text: "a fact", by: "claude#x" });
  memoryEdit(root, { name: "fact-one", text: "a corrected fact" });
  const log = readSurfaceLog(root);
  assert.deepEqual(log.map((e) => e.op), ["memory_add", "memory_edit"]);
  assert.equal(log[0].by, "claude#x");
  assert.equal(listSurfaceHistory(root, "memory/fact-one.md").versions.length, 1);
});

test("readSurfaceLog skips junk lines; recentSurfaceEdits excludes verdicts; history prunes to 20", () => {
  const root = tempRoot();
  ensureSurface(root);
  appendFileSync(path.join(root, ".ai-collab", "surface-log.jsonl"), "not json\n{nope}\n");
  for (let i = 0; i < 25; i++) writeSurfaceFile(root, "tool-guidance.md", `rule ${i}\n`);
  logSurfaceEdit(root, { t: Date.now(), op: "verdict", path: "tool-guidance.md", verdict: "helped", evidence: "used it" });
  assert.equal(readSurfaceLog(root).length, 26);
  assert.deepEqual(recentSurfaceEdits(root, 3).map((e) => e.op), ["write", "write", "write"]);
  assert.equal(listSurfaceHistory(root, "tool-guidance.md").versions.length, 20);
});
