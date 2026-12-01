// A Cursor reflectModel out of usage falls back along defaults.json fallbacks, to the first model that can reflect read-only.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLessons } from "../lib/lessons.ts";
import { reflectFallback, reflectSession } from "../lib/reflect.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NATIVE = "11111111-2222-3333-4444-555555555555";
const CWD = "/home/tester/proj";
const LESSON = { cue: "running this repo's tests", lesson: "Run tests with uv run pytest.", evidence: "bare pytest was not found" };
const FALLBACKS = ["codex:gpt-6.2-sol", "cursor:auto", "opencode:opencode/deepseek-v4.1-flash-free", "claude:claude-haiku-5-5"];
const OUT_OF_USAGE = "ActionRequiredError: You're out of usage. Switch to Auto, or ask your admin to increase your limit to continue.";

function fakeEnv(t, defaults) {
  const root = tempDir(t, "reflect-chain-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), AI_COLLAB_STATE_DIR: join(root, "state"), CLAUDE_CONFIG_DIR: join(root, "claude") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([{ root: CWD, project: "proj" }]));
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "defaults.json"), JSON.stringify(defaults));
  const dir = join(env.CLAUDE_CONFIG_DIR, "projects", CWD.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${NATIVE}.jsonl`), [
    { type: "user", message: { role: "user", content: [{ type: "text", text: "fix the flaky test" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "uv run pytest passes now" }] } },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  return env;
}

test("Cursor out of usage retries on the first read-only fallback, skipping harnesses that cannot reflect read-only", async (t) => {
  const env = fakeEnv(t, { reflectModel: "cursor:auto", models: { cursor: "auto" }, fallbacks: FALLBACKS });
  assert.deepEqual(reflectFallback(env), { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" });
  const asked = [];
  const run = async (file, args) => {
    asked.push([file, args.includes("plan") || args.includes("ask")]);
    if (file === "cursor-agent") return { code: 1, stdout: "", stderr: OUT_OF_USAGE };
    return { code: 0, stdout: JSON.stringify([LESSON]), stderr: "" };
  };
  const result = await reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.AI_COLLAB_STATE_DIR, env, run });
  assert.equal(result.status, "stored");
  assert.deepEqual(asked, [["cursor-agent", true], ["opencode", true]]);
  assert.match(result.detail, /^cursor:auto failed \(cursor-agent exited 1: ActionRequiredError.*\); answered by opencode:opencode\/deepseek-v4\.1-flash-free$/);
  assert.equal(readLessons(join(env.AI_COLLAB_STATE_DIR, "proj", "harness-lessons", "claude")).length, 1);
});

test("a local reflectModel still falls back to Cursor first; a chain without a read-only harness gives none", (t) => {
  assert.deepEqual(reflectFallback(fakeEnv(t, { reflectModel: "opencode:halogen/q", models: { cursor: "auto" }, fallbacks: FALLBACKS })), { harness: "cursor", model: "auto" });
  assert.equal(reflectFallback(fakeEnv(t, { reflectModel: "cursor:auto", models: { cursor: "auto" }, fallbacks: ["codex:gpt-6.2-sol", "claude:claude-haiku-5-5"] })), null);
  assert.equal(reflectFallback(fakeEnv(t, { reflectModel: "cursor:auto", models: { cursor: "auto" }, fallbacks: FALLBACKS, reflectFallback: false })), null);
});
