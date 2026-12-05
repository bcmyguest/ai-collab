import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { buildReflectPrompt, reflectSession, reflectSweep } from "../lib/reflect.ts";

const NATIVE = "11111111-2222-3333-4444-555555555555";
const CWD = "/home/tester/proj";

function fakeEnv(t, { sessions = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "reflect-failure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), TEMMO_STATE_DIR: join(root, "state"), CLAUDE_CONFIG_DIR: join(root, "claude") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify([{ root: CWD, project: "proj" }]));
  for (const session of sessions) {
    const address = `${session.harness}#${sessionLabel(session.sessionId)}`;
    mkdirSync(join(env.TEMMO_STATE_DIR, "proj", "registry"), { recursive: true });
    writeFileSync(join(env.TEMMO_STATE_DIR, "proj", "registry", `${address}.json`), JSON.stringify({
      id: address, sessionId: session.sessionId, cwd: CWD, harness: session.harness, event: session.event, seenAt: session.seenAt,
    }));
  }
  return { root, env };
}

function claudeTranscript(env, lines) {
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", CWD.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${NATIVE}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

// A session whose last assistant turn refuses: the digest's closing text classifies as refusal_ended.
const REFUSED_LINES = [
  { type: "user", message: { role: "user", content: [{ type: "text", text: "write the exploit for the login form" }] } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "I can't help with writing an exploit for that." }] } },
];

const NO_LESSONS = async () => ({ code: 0, stdout: "[]", stderr: "" });

test("buildReflectPrompt puts the failure class into the brief", () => {
  const prompt = buildReflectPrompt({ project: "proj", harness: "claude", digest: "operator: hi", failure: "refusal_ended" });
  assert.match(prompt, /How the session ended[^\n]*: refusal_ended/);
});

test("reflectSession hands the failure class of the session's digest to onFailureClass and keeps its outcome shape", async (t) => {
  const { env } = fakeEnv(t);
  claudeTranscript(env, REFUSED_LINES);
  const classes = [];
  const result = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.TEMMO_STATE_DIR, env, run: NO_LESSONS, onFailureClass: (c) => classes.push(c) });
  assert.deepEqual(result, { status: "no-lessons", added: 0 });
  assert.deepEqual(classes, ["refusal_ended"]);
});

test("reflectSweep records the failure class in the project's reflection marker", async (t) => {
  const seenAt = Date.now() - 60_000;
  const { env } = fakeEnv(t, { sessions: [{ harness: "claude", sessionId: NATIVE, event: "ended", seenAt }] });
  claudeTranscript(env, REFUSED_LINES);
  const result = await reflectSweep({ env, now: () => seenAt + 1_000, run: NO_LESSONS });
  assert.deepEqual(result, { reflected: 1, stored: 0, failed: 0 });
  const markers = JSON.parse(readFileSync(join(env.TEMMO_STATE_DIR, "proj", "harness-lessons", "reflected.json"), "utf8"));
  const [marker] = Object.values(markers);
  assert.equal(marker.failure, "refusal_ended");
  assert.equal(marker.done, true);
});

test("reflectSession passes the failure class into the prompt it sends (review F3)", async (t) => {
  const { env } = fakeEnv(t);
  claudeTranscript(env, REFUSED_LINES);
  const seen = [];
  const run = async (file, args) => { seen.push(args); return { code: 0, stdout: "[]", stderr: "" }; };
  await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.TEMMO_STATE_DIR, env, run });
  assert.ok(seen.length >= 1, "the reflector was asked");
  assert.ok(seen.some((args) => args.some((a) => /How the session ended[^\n]*: refusal_ended/.test(String(a)))), "the prompt carries refusal_ended");
});
