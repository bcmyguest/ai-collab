import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { readLessons } from "../lib/lessons.ts";
import { memoryAdd, readSurfaceLog } from "../lib/harness-surface.ts";
import {
  buildReflectPrompt, claudeTranscriptFile, codexTranscriptFile, digestClaudeText, digestCodexText,
  parseReflectReply, reflectCli, reflectEnabled, reflectEveryMs, reflectModel, reflectSession, reflectSweep, reflectTick,
} from "../lib/reflect.ts";

const NATIVE = "11111111-2222-3333-4444-555555555555";
const CWD = "/home/tester/proj";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "reflect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A fake environment: config dir holds projects.json (one project "proj"), state dir holds the session registry.
function fakeEnv(t, { sessions = [] } = {}) {
  const root = tempDir(t);
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), AI_COLLAB_STATE_DIR: join(root, "state"), CLAUDE_CONFIG_DIR: join(root, "claude") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([{ root: CWD, project: "proj" }]));
  for (const session of sessions) {
    const label = sessionLabel(session.sessionId);
    const address = `${session.harness}#${label}`;
    mkdirSync(join(env.AI_COLLAB_STATE_DIR, "proj", "registry"), { recursive: true });
    writeFileSync(join(env.AI_COLLAB_STATE_DIR, "proj", "registry", `${address}.json`), JSON.stringify({
      id: address, sessionId: session.sessionId, cwd: session.cwd || CWD, harness: session.harness,
      event: session.event, seenAt: session.seenAt, ...(session.name ? { name: session.name } : {}),
    }));
  }
  return { root, env };
}

// A Claude transcript for NATIVE under its launch-cwd project dir.
function claudeTranscript(env, lines) {
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", CWD.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${NATIVE}.jsonl`);
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

const CLAUDE_LINES = [
  { type: "user", message: { role: "user", content: [{ type: "text", text: "fix the flaky test" }] } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: "pytest" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "command not found: pytest" }] } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "uv run pytest passes now" }] } },
  { type: "user", message: { role: "user", content: [{ type: "text", text: "also use uv in CI" }] } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "done, CI updated" }] } },
  { isSidechain: true, message: { role: "user", content: [{ type: "text", text: "subagent noise" }] } },
];

test("the Claude digest keeps operator prompts, tool calls, failures and the closing text, and drops subagent lines", (t) => {
  const digest = digestClaudeText(CLAUDE_LINES.map((l) => JSON.stringify(l)).join("\n"));
  assert.match(digest, /^operator: fix the flaky test/m);
  assert.match(digest, /^tool: Bash pytest/m);
  assert.match(digest, /^tool error: command not found: pytest/m);
  assert.match(digest, /^assistant: uv run pytest passes now/m);
  assert.match(digest, /^operator: also use uv in CI/m);
  assert.match(digest, /^assistant: done, CI updated$/m);
  assert.ok(!digest.includes("subagent noise"));
});

test("the Codex digest marks failed commands as errors", (t) => {
  const lines = [
    { type: "event_msg", payload: { type: "user_message", message: "run the sweep" } },
    { type: "event_msg", payload: { type: "agent_message", message: "running now" } },
    { type: "event_msg", payload: { type: "command_execution", command: "make test", status: "failed", aggregated_output: "make: *** [test] Error 1" } },
    { type: "event_msg", payload: { type: "agent_message", message: "used uv run pytest instead" } },
  ];
  const digest = digestCodexText(lines.map((l) => JSON.stringify(l)).join("\n"));
  assert.match(digest, /^operator: run the sweep/m);
  assert.match(digest, /^tool error: make test -> make: \*\*\* \[test\] Error 1/m);
  assert.match(digest, /^assistant: used uv run pytest instead$/m);
});

test("transcript lookup finds the launch-cwd file, the fallback scan, and nothing for an unknown id", (t) => {
  const { env } = fakeEnv(t);
  const file = claudeTranscript(env, CLAUDE_LINES);
  assert.equal(claudeTranscriptFile(NATIVE, CWD, env), file);
  assert.equal(claudeTranscriptFile("99999999-0000-0000-0000-000000000000", CWD, env), "");
  assert.equal(claudeTranscriptFile("../escape", CWD, env), "");
  assert.equal(codexTranscriptFile("", env), "");
});

test("the reflection brief carries the contract, the outcome line, and the digest", (t) => {
  const prompt = buildReflectPrompt({ project: "proj", harness: "claude", digest: "operator: fix it", outcome: "flaky tests" });
  assert.match(prompt, /project "proj", harness "claude"/);
  assert.match(prompt, /No observation, no lesson/);
  assert.match(prompt, /What the session was working on: flaky tests/);
  assert.match(prompt, /operator: fix it/);
  assert.ok(!buildReflectPrompt({ project: "p", harness: "h", digest: "d" }).includes("What the session was working on"));
});

test("the reply parser takes fenced or bare JSON, drops lessons without evidence, and caps at three", (t) => {
  const good = [{ cue: "running python tests", lesson: "use uv", evidence: "pytest was missing" }, { cue: "any time", lesson: "no evidence", evidence: "" }];
  assert.deepEqual(parseReflectReply("```json\n" + JSON.stringify(good) + "\n```").lessons.map((l) => l.lesson), ["use uv"]);
  assert.deepEqual(parseReflectReply(`here: ${JSON.stringify(good)} done`).lessons.length, 1);
  const many = [];
  for (let i = 0; i < 6; i++) many.push({ cue: `c${i}`, lesson: `l${i}`, evidence: `e${i}` });
  assert.equal(parseReflectReply(JSON.stringify(many)).lessons.length, 3);
  assert.ok(parseReflectReply("no array here").error);
  assert.ok(parseReflectReply("[{oops}").error);
  assert.deepEqual(parseReflectReply("[]").lessons, []);
  assert.equal(parseReflectReply("[]").error, undefined);
});

test("the reflecting model comes from the env, then defaults.json, else the house cheap default", (t) => {
  const { env } = fakeEnv(t);
  assert.equal(reflectModel(env).model, "deepseek-v41-flash-1017-high");
  assert.deepEqual(reflectModel({ AI_COLLAB_REFLECT_MODEL: "claude:haiku" }), { harness: "claude", model: "haiku" });
  assert.deepEqual(reflectModel({ AI_COLLAB_REFLECT_MODEL: "bogus:x" }).harness, "cursor");
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "defaults.json"), JSON.stringify({ reflectModel: "claude:sonnet" }));
  assert.deepEqual(reflectModel(env), { harness: "claude", model: "sonnet" });
  assert.equal(reflectEnabled(env), true);
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "defaults.json"), JSON.stringify({ reflect: false }));
  assert.equal(reflectEnabled(env), false);
  assert.equal(reflectEnabled({ ...env, AI_COLLAB_REFLECT: "on" }), true);
  assert.equal(reflectEveryMs(env), 15 * 60_000);
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "defaults.json"), JSON.stringify({ reflectEveryMinutes: 60 }));
  assert.equal(reflectEveryMs(env), 60 * 60_000);
});

test("reflectSession digests the transcript, asks the model once, and stores only evidence-backed lessons", async (t) => {
  const { env } = fakeEnv(t);
  claudeTranscript(env, CLAUDE_LINES);
  const asked = [];
  const run = async (file, args) => {
    asked.push([file, args]);
    return {
      code: 0,
      stdout: "```json\n" + JSON.stringify([
        { cue: "running this repo's tests", lesson: "Run tests with uv run pytest; bare pytest is not installed.", evidence: "pytest failed with command not found, uv run pytest passed" },
        { cue: "any time", lesson: "generic advice without evidence", evidence: "" },
      ]) + "\n```",
      stderr: "",
    };
  };
  const result = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.AI_COLLAB_STATE_DIR, env, run });
  assert.equal(result.status, "stored");
  assert.equal(result.added, 1);
  assert.equal(asked.length, 1);
  assert.match(asked[0][1].join(" "), /fix the flaky test/);
  const lessons = readLessons(join(env.AI_COLLAB_STATE_DIR, "proj", "harness-lessons", "claude"));
  assert.equal(lessons.length, 1);
  assert.match(lessons[0].lesson, /uv run pytest/);
});

test("reflectSession writes nothing when the transcript is missing or the model answers with an empty array", async (t) => {
  const { env } = fakeEnv(t);
  const missing = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.AI_COLLAB_STATE_DIR, env, run: async () => ({ code: 0, stdout: "[]", stderr: "" }) });
  assert.equal(missing.status, "no-transcript");
  claudeTranscript(env, CLAUDE_LINES);
  const thin = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.AI_COLLAB_STATE_DIR, env, run: async () => ({ code: 0, stdout: "[]", stderr: "" }) });
  assert.equal(thin.status, "no-lessons");
  assert.equal(readLessons(join(env.AI_COLLAB_STATE_DIR, "proj", "harness-lessons", "claude")).length, 0);
  const broken = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.AI_COLLAB_STATE_DIR, env, run: async () => ({ code: 1, stdout: "", stderr: "usage limit" }) });
  assert.equal(broken.status, "failed");
  assert.match(broken.detail, /usage limit/);
});

test("the sweep reflects ended sessions once, ignores live, recent-event and old ones, and retries a failure", async (t) => {
  const now = 10 * 86_400_000;
  const ended = { harness: "claude", sessionId: NATIVE, event: "ended", seenAt: now - 60_000 };
  const { env } = fakeEnv(t, { sessions: [
    ended,
    { harness: "claude", sessionId: "22222222-2222-2222-2222-222222222222", event: "Stop", seenAt: now - 60_000 },
    { harness: "claude", sessionId: "33333333-3333-3333-3333-333333333333", event: "SessionEnd", seenAt: now - 30 * 3_600_000 },
  ] });
  claudeTranscript(env, CLAUDE_LINES);
  let calls = 0;
  const run = async () => {
    calls += 1;
    return { code: 0, stdout: JSON.stringify([{ cue: "running python tests", lesson: "use uv run pytest", evidence: "bare pytest was missing" }]), stderr: "" };
  };
  const first = await reflectSweep({ env, now: () => now, run });
  assert.deepEqual(first, { reflected: 1, stored: 1, failed: 0 });
  assert.equal(calls, 1);
  assert.equal(readLessons(join(env.AI_COLLAB_STATE_DIR, "proj", "harness-lessons", "claude")).length, 1);
  const second = await reflectSweep({ env, now: () => now, run });
  assert.deepEqual(second, { reflected: 0, stored: 0, failed: 0 });
  assert.equal(calls, 1);
  // A failed reflection retries on the next sweep; after MAX_TRIES ends it rests.
  const retry = fakeEnv(t, { sessions: [ended] });
  claudeTranscript(retry.env, CLAUDE_LINES);
  const failing = async () => ({ code: 1, stdout: "", stderr: "offline" });
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await reflectSweep({ env: retry.env, now: () => now, run: failing }), { reflected: 1, stored: 0, failed: 1 });
  }
  assert.deepEqual(await reflectSweep({ env: retry.env, now: () => now, run: failing }), { reflected: 0, stored: 0, failed: 0 });
});

test("the tick runs one checkpointed sweep step and reports the cut without re-running", async (t) => {
  const { env } = fakeEnv(t);
  const tick = reflectTick({ env, now: () => 5_000 });
  const steps = [];
  const wf = { step: async (name, fn) => { steps.push(name); return fn(); } };
  const result = await tick(new Date(1), new Date(2), wf);
  assert.deepEqual(steps, ["reflect.sweep"]);
  assert.equal(result.reflected, 0);
  assert.equal(result.scheduledTime, new Date(1).toISOString());
});

test("the CLI runs a sweep and prints the library", async (t) => {
  const now = 10 * 86_400_000;
  const { env } = fakeEnv(t, { sessions: [{ harness: "claude", sessionId: NATIVE, event: "ended", seenAt: now - 60_000 }] });
  claudeTranscript(env, CLAUDE_LINES);
  const chunks = [];
  const out = { write: (s) => chunks.push(s) };
  const code = await reflectCli({ cfg: { stateDir: env.AI_COLLAB_STATE_DIR, project: "proj" }, words: ["run", "--limit", "1"], out, err: out, env, now: () => now, run: async () => ({ code: 0, stdout: JSON.stringify([{ cue: "running python tests", lesson: "use uv", evidence: "pytest missing" }]), stderr: "" }) });
  assert.equal(code, 0);
  assert.match(chunks.join(""), /1 session\(s\) reflected, 1 lesson\(s\) stored/);
  const shown = [];
  const showOut = { write: (s) => shown.push(s) };
  assert.equal(await reflectCli({ cfg: { stateDir: env.AI_COLLAB_STATE_DIR, project: "proj" }, words: ["show"], out: showOut, err: showOut, env }), 0);
  assert.match(shown.join(""), /claude: 1 lesson\(s\)/);
  assert.match(shown.join(""), /use uv/);
  assert.equal(await reflectCli({ cfg: {}, words: ["bogus"], out: { write: () => {} }, err: { write: () => {} }, env }), 2);
});

test("the reply parser reads surface verdicts and requires evidence and a known verdict", () => {
  const reply = JSON.stringify([
    { surface: 2, verdict: "recurred", evidence: "the same failure happened again" },
    { surface: 1, verdict: "helped" },
    { surface: 9, verdict: "nonsense", evidence: "x" },
    { surface: 0, verdict: "unused", evidence: "zero index" },
  ]);
  assert.deepEqual(parseReflectReply(reply).verdicts, [{ index: 2, verdict: "recurred", evidence: "the same failure happened again" }]);
});

test("the brief lists recent surface edits and the verdict answer shape", (t) => {
  const prompt = buildReflectPrompt({ project: "p", harness: "claude", digest: "d", surface: [{ t: 1, op: "write", path: "tool-guidance.md", note: "uv policy" }] });
  assert.ok(prompt.includes("1. tool-guidance.md — uv policy"));
  assert.ok(prompt.includes('"verdict": "helped"|"unused"|"recurred"'));
  assert.ok(!buildReflectPrompt({ project: "p", harness: "claude", digest: "d" }).includes("verdict"));
});

test("reflectSession records surface verdicts against recent edits in the surface log", async (t) => {
  const { env } = fakeEnv(t);
  claudeTranscript(env, CLAUDE_LINES);
  const root = tempDir(t);
  memoryAdd(root, { name: "uv-policy", text: "use uv run pytest" });
  const run = async () => ({ code: 0, stdout: '[{"surface": 1, "verdict": "helped", "evidence": "the session ran uv run pytest after the note"}]', stderr: "" });
  const result = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.AI_COLLAB_STATE_DIR, env, run, root });
  assert.equal(result.status, "no-lessons", "a verdict alone stores no lesson");
  const verdict = readSurfaceLog(root).at(-1);
  assert.equal(verdict.op, "verdict");
  assert.equal(verdict.path, "memory/uv-policy.md");
  assert.equal(verdict.verdict, "helped");
});

test("the brief biases procedural lessons toward executable targets", (t) => {
  const prompt = buildReflectPrompt({ project: "p", harness: "claude", digest: "d" });
  assert.ok(prompt.includes("executable target"));
  assert.ok(prompt.includes("an agent runs a script"));
});
