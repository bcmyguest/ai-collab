// Fail-open vs fail-closed per guard (docs/security.md#when-a-guard-fails): what each one does when its input, state or the bus is broken.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unsafeAgentFlags, hostAgentRefusal } from "../lib/agent-guard.ts";
import { decideApproval } from "../lib/approvals.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { publish } from "../lib/messaging.ts";
import { approvalsDir } from "../lib/signed-approval.ts";
import { ownedFile, writeOwned } from "../lib/sessions/registry.ts";
import { MANAGED_ENV, SUBAGENT_DENIED } from "../lib/subagent-guard.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));
// Nothing listens on the discard port, so every bus call is refused.
const BUS_DOWN = "http://127.0.0.1:9";

function runHook(args, raw, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", (code) => resolve({ code, json: JSON.parse(out || "null") }));
    child.stdin.end(raw);
  });
}

function hookEnv(t) {
  const home = tempDir(t, "temmo-guard-fail-");
  return {
    home,
    env: {
      PATH: process.env.PATH, ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}), HOME: home, TEMMO_URL: BUS_DOWN, TEMMO_PROJECT: "demo", TEMMO_PEER: "claude",
      TEMMO_STATE_DIR: join(home, "state"), TEMMO_TIMEOUT_MS: "500", TEMMO_ACTIVITY: "off",
    },
  };
}

test("subagent guard: the managed denial needs no bus, and a payload the hook cannot parse fails open", async (t) => {
  const { env } = hookEnv(t);
  const managed = { ...env, [MANAGED_ENV]: "1" };
  const call = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s-1", cwd: "/tmp", tool_name: "Agent", tool_input: { prompt: "x" } });
  const denied = await runHook(["--read-gate", "--host", "claude"], call, managed);
  assert.equal(denied.code, 0);
  assert.equal(denied.json.hookSpecificOutput.permissionDecision, "deny");
  const broken = await runHook(["--read-gate", "--host", "claude"], call.slice(0, -1), managed);
  assert.deepEqual(broken, { code: 0, json: {} });
});

test("subagent guard: an owned record that cannot be read is not managed, so a Cursor subagent start goes ahead", async (t) => {
  const { home, env } = hookEnv(t);
  const conversation = "deadbeef-1111-2222-3333-444455556666";
  const label = sessionLabel(conversation);
  const cfg = loadConfig({ ...env, TEMMO_PEER: "cursor", TEMMO_SESSION: label }, { cwd: home, host: "cursor", session: label });
  const input = JSON.stringify({ hook_event_name: "subagentStart", conversation_id: conversation, workspace_roots: [home], cursor_version: "2026.11.22" });
  const cursorEnv = { ...env, TEMMO_PEER: "cursor" };
  writeOwned(cfg, { label, address: `cursor#${label}`, harness: "cursor", project: "demo", cwd: home, managed: true, status: "idle" });
  assert.deepEqual((await runHook(["--read-gate", "--host", "cursor"], input, cursorEnv)).json,
    { permission: "deny", user_message: SUBAGENT_DENIED, agent_message: SUBAGENT_DENIED });
  writeFileSync(ownedFile(cfg, label), "{not json");
  assert.deepEqual(await runHook(["--read-gate", "--host", "cursor"], input, cursorEnv), { code: 0, json: {} });
});

test("signed approval gate: a corrupt stored token allows nothing", async (t) => {
  const { env } = hookEnv(t);
  const raw = "raw-session-guard-fail";
  const pending = join(approvalsDir(env), "pending", sessionLabel(raw));
  mkdirSync(pending, { recursive: true });
  writeFileSync(join(pending, "0000.tok"), "signed:garbage.garbage");
  const call = JSON.stringify({ hook_event_name: "PreToolUse", session_id: raw, cwd: env.HOME, tool_name: "Bash", tool_input: { command: "ls" } });
  assert.deepEqual(await runHook(["--approval-gate", "--host", "claude"], call, env), { code: 0, json: {} });
  assert.deepEqual(await runHook(["--read-gate", "--host", "claude"], call, env), { code: 0, json: {} });
});

test("phone approvals: with the bus down the hook returns no decision at once, so the harness shows its own prompt", async (t) => {
  const { env } = hookEnv(t);
  const cfg = { ...loadConfig({ ...env, TEMMO_APPROVAL_S: "60" }), session: "aabbccddeeff0011" };
  const tried = [];
  const send = (...args) => publish(...args).catch((error) => { tried.push(error); throw error; });
  const started = Date.now();
  const out = await decideApproval(cfg, { host: "claude", key: "permissionrequest", input: { tool_name: "Bash", tool_input: { command: "ls" } }, send });
  assert.deepEqual(out, {});
  assert.equal(tried.length, 1, "the card publish reached the bus and failed");
  assert.ok(Date.now() - started < 30_000, "returned before the 60 s approval deadline");
});

test("host agent guard: a denylist, so an unlisted approvals-off flag passes and any --dangerously-* flag is refused", () => {
  assert.deepEqual(unsafeAgentFlags(["claude", "--skip-every-prompt"]), []);
  assert.equal(hostAgentRefusal(["claude", "--skip-every-prompt"], { env: {} }), "");
  assert.deepEqual(unsafeAgentFlags(["claude", "--dangerously-anything"]), ["--dangerously-anything"]);
  assert.match(hostAgentRefusal(["claude", "--dangerously-anything"], { env: {} }), /^refused to run claude/);
});

const oncebitten = spawnSync("oncebitten", ["--version"]).status === 0;

test("oncebitten steer: a payload it cannot read, or a cwd outside a repository, exits 0 with no decision", { skip: !oncebitten && "oncebitten not on PATH" }, (t) => {
  const outside = tempDir(t, "temmo-guard-ob-");
  const push = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push origin main" }, cwd: outside });
  for (const [input, cwd] of [["not json", process.cwd()], [push, outside]]) {
    const r = spawnSync("oncebitten", ["steer", "--host", "claude"], { input, cwd, encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
});
