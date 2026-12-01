import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLessons } from "../lib/lessons.ts";
import { reflectFallback, reflectSession } from "../lib/reflect.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NATIVE = "11111111-2222-3333-4444-555555555555";
const CWD = "/home/tester/proj";
const HALOGEN = "opencode:halogen/halogen-qwen3.8-flash-next";
const LESSON = { cue: "running this repo's tests", lesson: "Run tests with uv run pytest.", evidence: "bare pytest was not found" };

function fakeEnv(t, defaults) {
  const root = tempDir(t, "reflect-fallback-");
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

// The local model server is down: opencode exits 1; any other harness answers one lesson.
function localModelDown() {
  const asked = [];
  const run = async (file, args) => {
    asked.push(file);
    if (file === "opencode") return { code: 1, stdout: "", stderr: "ECONNREFUSED: Unable to connect" };
    return { code: 0, stdout: JSON.stringify([LESSON]), stderr: "" };
  };
  return { asked, run };
}

const reflect = (env, run) => reflectSession({ project: "proj", harness: "claude", nativeId: NATIVE, cwd: CWD, stateDir: env.AI_COLLAB_STATE_DIR, env, run });

test("a reflection whose local model is down retries once on the Cursor model and says so", async (t) => {
  const env = fakeEnv(t, { reflectModel: HALOGEN, models: { cursor: "deepseek-v4" } });
  assert.deepEqual(reflectFallback(env), { harness: "cursor", model: "deepseek-v4" });
  const { asked, run } = localModelDown();
  const result = await reflect(env, run);
  assert.equal(result.status, "stored");
  assert.equal(result.added, 1);
  assert.deepEqual(asked, ["opencode", "cursor-agent"]);
  assert.match(result.detail, new RegExp(`^${HALOGEN} failed \\(opencode exited 1: ECONNREFUSED: Unable to connect\\); answered by cursor:deepseek-v4$`));
  assert.equal(readLessons(join(env.AI_COLLAB_STATE_DIR, "proj", "harness-lessons", "claude")).length, 1);
});

test("both models failing reports both; reflectFallback false or a Cursor reflectModel never retries", async (t) => {
  const env = fakeEnv(t, { reflectModel: HALOGEN });
  const result = await reflect(env, async (file) => ({ code: 1, stdout: "", stderr: `${file} broke` }));
  assert.equal(result.status, "failed");
  assert.match(result.detail, /^opencode exited 1: opencode broke; cursor:\S+: cursor-agent exited 1: cursor-agent broke$/);

  const strict = fakeEnv(t, { reflectModel: HALOGEN, reflectFallback: false });
  assert.equal(reflectFallback(strict), null);
  const down = localModelDown();
  assert.equal((await reflect(strict, down.run)).status, "failed");
  assert.deepEqual(down.asked, ["opencode"]);

  assert.equal(reflectFallback(fakeEnv(t, {})), null, "the default model has nothing to fall back to");
  assert.equal(reflectFallback(fakeEnv(t, { reflectModel: "cursor:gpt-5", models: { cursor: "gpt-5" } })), null);
});
