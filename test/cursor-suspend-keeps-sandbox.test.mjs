// A runner stop calls suspend() before it closes the handles: a closed Cursor session then leaves its sandbox in place
// (the next boot restores the claim and the session resumes into it), where a plain close deletes the last one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CURSOR = path.join(HERE, "helpers", "fake-cursor-agent.mjs");
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(CURSOR, 0o755);
chmodSync(OPENSHELL, 0o755);
const SAVED_TMPDIR = process.env.TMPDIR ?? "/tmp";
const ID = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const ctx = () => ({ emit() {}, log() {}, signal: new AbortController().signal });

async function closeOne(t, suspend) {
  const home = tempDir(t, "ai-collab-cursor-suspend-");
  const root = path.join(home, "repo");
  const version = path.join(home, "cursor-agent", "versions", "2026.11.22-fake");
  for (const dir of [root, version]) mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", root]);
  writeFileSync(path.join(root, "host.txt"), "host\n");
  execFileSync("git", ["-C", root, ...ID, "add", "host.txt"]);
  execFileSync("git", ["-C", root, ...ID, "commit", "--quiet", "-m", "init"]);
  writeFileSync(path.join(version, "cursor-agent"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(path.join(version, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const scratch = path.join(home, "tmp");
  mkdirSync(scratch);
  process.env.TMPDIR = scratch;
  t.after(() => { process.env.TMPDIR = SAVED_TMPDIR; });
  const env = {
    PATH: process.env.PATH, HOME: home, AI_COLLAB_CURSOR_BIN: CURSOR, AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_CURSOR_TREE: version,
    FAKE_CURSOR_LOG: path.join(home, "cursor.log"), FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"),
    FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"), FAKE_SANDBOX_CURSOR_BIN: CURSOR,
  };
  const adapter = cursorAdapter({ env });
  const handle = await adapter.open({ project: "demo", cwd: root, place: "openshell", permissionMode: "full-access", permission: { force: true }, env }, ctx());
  if (suspend) adapter.suspend();
  await handle.close();
  await adapter.shutdown();
  return JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes;
}

test("closing a session after suspend() keeps its sandbox", async (t) => {
  assert.equal((await closeOne(t, true)).length, 1);
});

test("closing the last session without suspend() still deletes the sandbox", async (t) => {
  assert.deepEqual(await closeOne(t, false), []);
});
