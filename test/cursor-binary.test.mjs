/** cursorBinary must pick the real Cursor CLI even when another build owns the `agent`/`cursor-agent` launcher names. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cursorBinary } from "../lib/harness.ts";
import { findExecutable } from "../lib/sessions/scope.ts";
import { treeOf } from "../runner/adapters/cursor.mjs";

const bin = (dir, name) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), "#!/bin/sh\n", { mode: 0o755 }); };

/** A home holding Cursor version trees: <home>/.local/share/cursor-agent/versions/<v>/{cursor-agent|agent,node}. */
function homeWithTrees(t, ...versions) {
  const home = mkdtempSync(join(tmpdir(), "ai-collab-cursor-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const trees = {};
  for (const v of versions) {
    const dir = join(home, ".local", "share", "cursor-agent", "versions", v);
    bin(dir, "cursor-agent");
    bin(dir, "node");
    trees[v] = dir;
  }
  return { home, trees };
}

/** A directory of Grok Build lookalikes: one standalone binary symlinked under both launcher names. */
function grokLookalikes(t) {
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-grok-bin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  bin(dir, "agent-host-2.0.6-linux-x86_64");
  for (const name of ["agent", "cursor-agent", "grok"]) symlinkSync(join(dir, "agent-host-2.0.6-linux-x86_64"), join(dir, name));
  return dir;
}

test("a grok-style lookalike on PATH loses to the real version tree", (t) => {
  const { home, trees } = homeWithTrees(t, "2026.11.30-aaa");
  const grok = grokLookalikes(t);
  const picked = cursorBinary(grok, home);
  assert.equal(picked, join(trees["2026.11.30-aaa"], "cursor-agent"), "the version tree binary is picked by absolute path");
  assert.equal(treeOf(picked, ""), trees["2026.11.30-aaa"], "the picked binary resolves to its upload tree");
});

test("the newest version tree wins", (t) => {
  const { home, trees } = homeWithTrees(t, "2026.11.30-aaa", "2026.12.01-bbb");
  assert.equal(cursorBinary(grokLookalikes(t), home), join(trees["2026.12.01-bbb"], "cursor-agent"));
});

test("a symlink into a version tree on PATH is the CLI and keeps its bare name", (t) => {
  const { home, trees } = homeWithTrees(t, "2026.12.01-bbb");
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-launcher-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(join(trees["2026.12.01-bbb"], "cursor-agent"), join(dir, "agent"));
  assert.equal(cursorBinary(dir, home), "agent");
});

test("a plain wrapper on PATH still counts, and nothing installed names the first binary", (t) => {
  const { home } = homeWithTrees(t);
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-wrapper-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  bin(dir, "cursor-agent");
  assert.equal(cursorBinary(dir, home), "cursor-agent");
  assert.equal(cursorBinary("", home), "agent", "no CLI anywhere falls back to the first launcher name");
});

test("findExecutable takes an absolute name as itself", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-abs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  bin(dir, "cursor-agent");
  assert.equal(findExecutable(join(dir, "cursor-agent"), ""), join(dir, "cursor-agent"));
  assert.equal(findExecutable(join(dir, "missing"), ""), "");
});
