// Harness² phase 3, system channel: the hook's SessionStart carries the lesson note as harness system context,
// never as prompt text. Claude, Codex and Cursor get it in additionalContext (their system reminder); OpenCode and
// pi get a top-level lessons field their plugin or extension places on the system prompt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { lessonsDir, NOTE_TAG, storeLessons } from "../lib/lessons.ts";
import { writeOwned } from "../lib/sessions/registry.ts";

const HOOK = fileURLToPath(new URL("../scripts/ai-collab-hook.mjs", import.meta.url));
const SESSION_ID = "s-lessons-1";
const CWD = "/srv/demo";

function runHook(args, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify(input));
  });
}

const output = async (args, input, env) => JSON.parse((await runHook(args, input, env)).out.trim().split("\n").pop() || "{}");
const contextOf = (out) => out?.hookSpecificOutput?.additionalContext ?? "";

// One lesson per harness library, so each host's note has a line to find.
async function setup(t, extra = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  // A node built outside the default loader path needs LD_LIBRARY_PATH in the hook child's minimal env.
  const env = peerEnv(fake, { peer: "operator", ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}), ...extra });
  for (const harness of ["claude", "codex", "opencode", "pi"]) {
    storeLessons(lessonsDir(env.AI_COLLAB_STATE_DIR, "demo", harness), harness, [
      { cue: "running the Python tests", lesson: "use uv run pytest", evidence: "bare pytest was missing" },
    ]);
  }
  return { env };
}

const start = (extra = {}) => ({ hook_event_name: "SessionStart", session_id: SESSION_ID, cwd: CWD, source: "startup", ...extra });

test("claude SessionStart carries the note in additionalContext, not a field", async (t) => {
  const { env } = await setup(t);
  const out = await output(["--host", "claude"], start(), env);
  assert.match(contextOf(out), new RegExp(`<${NOTE_TAG}>`));
  assert.match(contextOf(out), /- When running the Python tests: use uv run pytest/);
  assert.equal(out.lessons, undefined);
});

test("codex SessionStart carries the note in hookSpecificOutput only", async (t) => {
  const { env } = await setup(t);
  const out = await output(["--host", "codex"], start(), env);
  assert.match(contextOf(out), /- When running the Python tests: use uv run pytest/);
  assert.equal(out.additional_context, undefined, "codex rejects unknown fields");
  assert.equal(out.lessons, undefined);
});

test("opencode and pi get the note in a lessons field, kept out of additionalContext", async (t) => {
  const { env } = await setup(t);
  for (const host of ["opencode", "pi"]) {
    const out = await output(["--host", host], start(), env);
    assert.match(out.lessons ?? "", new RegExp(`<${NOTE_TAG}>`));
    assert.match(out.lessons ?? "", /- When running the Python tests: use uv run pytest/);
    assert.ok(!contextOf(out).includes(NOTE_TAG), `${host} must not get the note inline`);
  }
});

test("a resume continues a conversation that already carries the note", async (t) => {
  const { env } = await setup(t);
  const claude = await output(["--host", "claude"], start({ source: "resume" }), env);
  assert.ok(!contextOf(claude).includes(NOTE_TAG));
  const opencode = await output(["--host", "opencode"], start({ source: "resume" }), env);
  assert.equal(opencode.lessons, undefined);
});

test("an owned session still gets the note: the runner cannot inject system context itself", async (t) => {
  const { env } = await setup(t);
  const cfg = loadConfig(env, { cwd: CWD });
  writeOwned(cfg, { v: 1, label: sessionLabel(SESSION_ID), address: `claude#${sessionLabel(SESSION_ID)}`, workflowId: "session-x", harness: "claude", nativeId: SESSION_ID, project: "demo", cwd: CWD, place: "folder", permissionMode: "auto", status: "idle", run: null, approvals: [], createdAt: Date.now() });
  const claude = await output(["--host", "claude"], start(), env);
  assert.match(contextOf(claude), /- When running the Python tests: use uv run pytest/);
  const opencode = await output(["--host", "opencode"], start(), env);
  assert.match(opencode.lessons ?? "", /- When running the Python tests: use uv run pytest/);
});

test("AI_COLLAB_LESSONS=off sends no note on either channel", async (t) => {
  const { env } = await setup(t, { AI_COLLAB_LESSONS: "off" });
  const claude = await output(["--host", "claude"], start(), env);
  assert.ok(!contextOf(claude).includes(NOTE_TAG));
  const opencode = await output(["--host", "opencode"], start(), env);
  assert.equal(opencode.lessons, undefined);
});
