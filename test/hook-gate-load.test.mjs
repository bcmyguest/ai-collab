import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/ai-collab-hook.mjs", import.meta.url));
// Modules only delivery and activity need: a gate-only call must not load them.
const DELIVERY = ["lib/hook.mjs", "lib/messaging.ts", "lib/activity.ts", "lib/approvals.ts", "lib/stop.ts", "lib/code-run.ts"];

// Runs the hook with a resolve hook that records every module URL it loads.
function runTraced(args, input) {
  const dir = tempDir({ after }, "ai-collab-hook-load-");
  const log = path.join(dir, "loaded.log");
  const tracer = path.join(dir, "trace.mjs");
  writeFileSync(log, "");
  writeFileSync(tracer, `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
registerHooks({ resolve(spec, ctx, next) { const r = next(spec, ctx); appendFileSync(${JSON.stringify(log)}, r.url + "\\n"); return r; } });
`);
  const env = { PATH: process.env.PATH, HOME: dir, AI_COLLAB_URL: "http://127.0.0.1:9", AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "claude", AI_COLLAB_STATE_DIR: path.join(dir, "state") };
  const r = spawnSync(process.execPath, ["--import", tracer, HOOK, ...args], { input: JSON.stringify(input), env, cwd: dir, encoding: "utf8", timeout: 20_000 });
  return { out: r.stdout.trim(), loaded: readFileSync(log, "utf8") };
}

const call = { hook_event_name: "PreToolUse", session_id: "0123456789abcdef-1111", tool_name: "Bash", tool_input: { command: "ls -la" } };

test("a read-gate call answers without loading the delivery and activity modules", () => {
  const { out, loaded } = runTraced(["--read-gate", "--host", "claude"], call);
  assert.equal(out, "{}");
  assert.match(loaded, /lib\/store-read\.ts/);
  for (const file of DELIVERY) assert.doesNotMatch(loaded, new RegExp(file.replace(".", "\\.")), file);
});

test("an activity call still loads the event handler", () => {
  const { out, loaded } = runTraced(["--activity", "--host", "claude"], call);
  assert.equal(out, "{}");
  assert.match(loaded, /lib\/hook\.mjs/);
  assert.match(loaded, /lib\/activity\.ts/);
});
