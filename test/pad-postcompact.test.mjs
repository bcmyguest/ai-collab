// PostCompact hook output: the activity-only registration returns the session's pad as additional context,
// {} when there is none, and {} when the session started with the pad off (docs/roadmap.md stage 3).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sessionLabel } from "../lib/config.ts";
import { updatePad } from "../lib/pad.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";

const HOOK = fileURLToPath(new URL("../scripts/ai-collab-hook.mjs", import.meta.url));

function runHook(args, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify(input));
  });
}

async function setup(t, extra = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  // LD_LIBRARY_PATH keeps the hook child alive on hosts whose node needs it (this sandbox); unset elsewhere.
  const env = { ...peerEnv(fake, { peer: "alice", ...extra }), ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) };
  const session = sessionLabel("s-1");
  return { env, session, cfg: { stateDir: env.AI_COLLAB_STATE_DIR, project: "demo", peer: "alice", session } };
}

const postCompact = (env, session) => runHook(["--activity", "--host", "claude"], { hook_event_name: "PostCompact", session_id: "s-1", cwd: "/tmp" }, env);

test("PostCompact returns the session's pad as additional context", async (t) => {
  const { env, session, cfg } = await setup(t);
  updatePad(cfg, { label: session, sections: { objective: "keep the compacted session on course", plan: "finish piece 2" } });
  const r = await postCompact(env, session);
  assert.equal(r.code, 0);
  const obj = JSON.parse(r.out);
  assert.equal(obj.hookSpecificOutput.hookEventName, "PostCompact");
  assert.match(obj.hookSpecificOutput.additionalContext, /## Objective\nkeep the compacted session on course/);
  assert.match(obj.hookSpecificOutput.additionalContext, /## Remaining plan\nfinish piece 2/);
});

test("PostCompact prints {} when the session has no pad", async (t) => {
  const { env } = await setup(t);
  const r = await postCompact(env);
  assert.deepEqual(JSON.parse(r.out), {});
});

test("PostCompact prints {} for a session that started with the pad off", async (t) => {
  const { env, session, cfg } = await setup(t);
  updatePad(cfg, { label: session, sections: { objective: "hidden" } });
  writeOwned(cfg, { label: session, status: "running", padOff: true });
  const r = await postCompact(env, session);
  assert.deepEqual(JSON.parse(r.out), {});
});
