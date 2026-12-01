import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FALLBACK_MODEL } from "../lib/harness.ts";
import { reflectModel } from "../lib/reflect.ts";
import { tempDir } from "./helpers/tmp.mjs";

function home(t, defaults) {
  const dir = tempDir(t, "reflect-model-");
  mkdirSync(join(dir, ".config", "ai-collab"), { recursive: true });
  if (defaults) writeFileSync(join(dir, ".config", "ai-collab", "defaults.json"), JSON.stringify(defaults));
  return { HOME: dir, XDG_CONFIG_HOME: join(dir, ".config") };
}

// A paid Cursor model that is out of usage failed every reflection while defaults.json named Cursor's auto model.
test("with no reflectModel, the reflector uses the configured Cursor model", (t) => {
  assert.deepEqual(reflectModel(home(t, { models: { cursor: "auto" } })), { harness: "cursor", model: "auto" });
});

test("reflectModel and AI_COLLAB_REFLECT_MODEL still win, and no config keeps the house default", (t) => {
  assert.deepEqual(reflectModel(home(t, { models: { cursor: "auto" }, reflectModel: "opencode:opencode/deepseek-v4.1-flash-free" })),
    { harness: "opencode", model: "opencode/deepseek-v4.1-flash-free" });
  assert.deepEqual(reflectModel({ ...home(t, { models: { cursor: "auto" } }), AI_COLLAB_REFLECT_MODEL: "claude:claude-haiku-5-5" }),
    { harness: "claude", model: "claude-haiku-5-5" });
  assert.deepEqual(reflectModel(home(t)), { harness: "cursor", model: FALLBACK_MODEL });
});
