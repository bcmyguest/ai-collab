import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { reflectSweep } from "../lib/reflect.ts";
import { SHARED_PROCESS_IDLE_MS } from "../lib/sessions/registry.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("an OpenCode session on the shared server is reflected once its last Stop goes offline", async (t) => {
  const root = tempDir(t, "reflect-oc-end-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), AI_COLLAB_STATE_DIR: join(root, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([{ root: "/repo", project: "proj" }]));
  const registry = join(env.AI_COLLAB_STATE_DIR, "proj", "registry");
  mkdirSync(registry, { recursive: true });
  const service = { pid: process.pid, pidStart: processStart(process.pid) };
  const now = Date.now();
  const write = (harness, native, event, seenAt) => {
    const id = `${harness}#${sessionLabel(native)}`;
    writeFileSync(join(registry, `${id}.json`), JSON.stringify({ id, sessionId: native, cwd: "/repo", harness, event, seenAt, ...service }));
    return id;
  };
  const finished = write("opencode", "ses_finished", "Stop", now - SHARED_PROCESS_IDLE_MS - 60_000);
  write("opencode", "ses_between_turns", "Stop", now - 60_000);
  write("opencode", "ses_mid_turn", "PostToolUse", now - SHARED_PROCESS_IDLE_MS - 60_000);
  write("claude", "claude-live", "Stop", now - SHARED_PROCESS_IDLE_MS - 60_000);

  const result = await reflectSweep({ env, now: () => now, run: async () => ({ code: 0, stdout: "[]", stderr: "" }) });
  assert.equal(result.reflected, 1);
  const markers = JSON.parse(readFileSync(join(env.AI_COLLAB_STATE_DIR, "proj", "harness-lessons", "reflected.json"), "utf8"));
  assert.deepEqual(Object.keys(markers), [finished]);
});
