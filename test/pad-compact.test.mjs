// After a compaction Claude fires SessionStart with source "compact"; that hook's context carries the pad (docs/roadmap.md stage 3).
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

const sessionStart = (env, source) => runHook(["--host", "claude"], { hook_event_name: "SessionStart", source, session_id: "s-1", cwd: "/tmp" }, env);
const context = (r) => (r.out.trim() ? JSON.parse(r.out).hookSpecificOutput?.additionalContext ?? "" : "");

test("SessionStart after a compaction carries the session's pad", async (t) => {
  const { env, session, cfg } = await setup(t);
  updatePad(cfg, { label: session, sections: { objective: "keep the compacted session on course", plan: "finish piece 2" } });
  const r = await sessionStart(env, "compact");
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.out).hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(context(r), /## Objective\nkeep the compacted session on course/);
  assert.match(context(r), /## Remaining plan\nfinish piece 2/);
});

test("SessionStart at startup leaves the pad out", async (t) => {
  const { env, session, cfg } = await setup(t);
  updatePad(cfg, { label: session, sections: { objective: "only after a compaction" } });
  assert.doesNotMatch(context(await sessionStart(env, "startup")), /session pad/);
});

test("SessionStart after a compaction adds nothing for a session with no pad", async (t) => {
  const { env } = await setup(t);
  assert.doesNotMatch(context(await sessionStart(env, "compact")), /session pad/);
});

test("an owned session that started with the pad off gets no pad after a compaction", async (t) => {
  const { env, session, cfg } = await setup(t);
  updatePad(cfg, { label: session, sections: { objective: "hidden" } });
  writeOwned(cfg, { label: session, status: "running", padOff: true });
  assert.doesNotMatch(context(await sessionStart(env, "compact")), /session pad/);
});

test("an owned session gets its pad after a compaction", async (t) => {
  const { env, session, cfg } = await setup(t);
  updatePad(cfg, { label: session, sections: { objective: "owned and compacted" } });
  writeOwned(cfg, { label: session, status: "running" });
  assert.match(context(await sessionStart(env, "compact")), /## Objective\nowned and compacted/);
});
