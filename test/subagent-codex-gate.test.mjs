// Codex shells: its PreToolUse hook runs --activity only, so the managed shell-start gate must run there too.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MANAGED_ENV, SHELL_START_DENIED, shellHarnessStart } from "../lib/subagent-guard.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));

function runHook(args, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => resolve(JSON.parse(out || "null")));
    child.stdin.end(JSON.stringify(input));
  });
}

const shell = (command) => ({ hook_event_name: "PreToolUse", session_id: "s-codex", cwd: "/tmp", tool_name: "Bash", tool_input: { command } });

test("shellHarnessStart reads the Codex shell tool", () => {
  assert.equal(shellHarnessStart("codex", "pretooluse", shell("claude -p hi")), true);
  assert.equal(shellHarnessStart("codex", "pretooluse", shell("ls")), false);
});

test("a managed Codex session's activity hook denies a shell harness start; an operator session's does not", async (t) => {
  const home = tempDir(t, "temmo-codex-gate-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: home, TEMMO_URL: "http://127.0.0.1:9", TEMMO_PROJECT: "demo", TEMMO_STATE_DIR: join(home, "state"), TEMMO_TIMEOUT_MS: "500", TEMMO_ACTIVITY: "off" };
  const denied = await runHook(["--activity", "--host", "codex"], shell("nohup codex exec 'go'"), { ...env, [MANAGED_ENV]: "1" });
  assert.equal(denied.hookSpecificOutput?.permissionDecision, "deny");
  assert.equal(denied.hookSpecificOutput.permissionDecisionReason, SHELL_START_DENIED);
  const allowed = await runHook(["--activity", "--host", "codex"], shell("nohup codex exec 'go'"), env);
  assert.notEqual(allowed?.hookSpecificOutput?.permissionDecision, "deny");
});
