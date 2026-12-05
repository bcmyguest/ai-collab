// Agent sessions the runner or a builder starts may not restart the temmo services or deploy; the operator's shell may.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SERVICE_CONTROL_DENIED, agentSessionEnv, serviceControlRefusal, serviceControlWords } from "../lib/agent-guard.ts";
import { MANAGED_ENV, shellServiceControl, subagentDenial } from "../lib/subagent-guard.ts";
import { deploy } from "../lib/land-cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HOOK = fileURLToPath(new URL("../scripts/temmo-hook.mjs", import.meta.url));
const words = (s) => s.split(/\s+/);
const bash = (command) => ({ hook_event_name: "PreToolUse", session_id: "s-1", cwd: "/tmp", tool_name: "Bash", tool_input: { command } });

test("serviceControlWords: systemctl stop verbs on a temmo unit, pkill temmo, temmo deploy", () => {
  for (const cmd of [
    "systemctl --user restart temmo-runner", "sudo systemctl stop temmo-bus.service", "systemctl --user kill ai-collab-ui",
    "systemctl --user restart 'temmo-*'", "systemd-run --user --collect systemctl --user restart temmo-ui",
    'bash -c "systemctl --user try-restart temmo-runner"', "pkill -f temmo-runner", "killall temmo",
    "temmo deploy", "temmo deploy --force", "/usr/bin/node scripts/temmo.mjs deploy --main", "npx temmo deploy", "ai-collab deploy --if-moved",
  ]) assert.equal(serviceControlWords(words(cmd)), true, cmd);
  for (const cmd of [
    "systemctl --user status temmo-runner", "systemctl --user restart pipewire", "systemctl --user stop temmo-builder-x1",
    "journalctl --user -u temmo-runner", "temmo deploy --help", "temmo land 12", "pkill -f vite", "npm test",
  ]) assert.equal(serviceControlWords(words(cmd)), false, cmd);
});

test("shellServiceControl: reads Claude, Codex and OpenCode Bash and Cursor shell calls, any segment", () => {
  assert.equal(shellServiceControl("claude", "pretooluse", bash("npm test && systemctl --user restart temmo-runner")), true);
  assert.equal(shellServiceControl("codex", "pretooluse", bash("temmo deploy")), true);
  assert.equal(shellServiceControl("opencode", "pretooluse", { tool_name: "bash", tool_input: { command: "temmo deploy --force" } }), true);
  assert.equal(shellServiceControl("cursor", "beforeshellexecution", { command: "systemctl --user stop temmo-bus" }), true);
  assert.equal(shellServiceControl("claude", "pretooluse", bash("systemctl --user status temmo-runner")), false);
  assert.equal(shellServiceControl("claude", "pretooluse", { tool_name: "Read", tool_input: { file_path: "temmo deploy" } }), false);
});

test("agentSessionEnv and serviceControlRefusal: managed, runner-owned and builder sessions refuse; the operator's shell does not", () => {
  assert.equal(agentSessionEnv({ [MANAGED_ENV]: "1" }), true);
  assert.equal(agentSessionEnv({ TEMMO_OWNED: "claude" }), true);
  assert.equal(agentSessionEnv({ TEMMO_BUILDER: "1" }), true);
  assert.equal(agentSessionEnv({}), false);
  assert.equal(serviceControlRefusal({ TEMMO_OWNED: "codex" }), SERVICE_CONTROL_DENIED);
  assert.equal(serviceControlRefusal({}), "");
});

function writers() {
  const out = [], err = [];
  return { out, err, io: { out: { write: (m) => { out.push(m); } }, err: { write: (m) => { err.push(m); } } } };
}
const never = async () => { throw new Error("must not run a command"); };

test("deploy refuses in an agent session before running anything, help still prints", async () => {
  for (const env of [{ [MANAGED_ENV]: "1" }, { TEMMO_OWNED: "claude" }, { TEMMO_BUILDER: "1" }]) {
    const { out, err, io } = writers();
    assert.equal(await deploy(["--force"], { env, run: never, inflight: never, ...io }), 1);
    assert.deepEqual(err, [`temmo: deploy: ${SERVICE_CONTROL_DENIED}\n`]);
    assert.deepEqual(out, []);
  }
  const { out, io } = writers();
  assert.equal(await deploy(["--help"], { env: { [MANAGED_ENV]: "1" }, run: never, ...io }), 0);
  assert.match(out[0], /^Usage: temmo deploy/);
});

function runHook(args, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", (code) => resolve({ code, json: JSON.parse(out || "null") }));
    child.stdin.end(JSON.stringify(input));
  });
}

test("hook denies a service restart or deploy from a managed or runner-owned session only", async (t) => {
  const home = tempDir({ after }, "temmo-service-guard-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? "", HOME: home, TEMMO_URL: "http://127.0.0.1:9", TEMMO_PROJECT: "demo", TEMMO_PEER: "claude",
    TEMMO_STATE_DIR: join(home, "state"), TEMMO_TIMEOUT_MS: "500", TEMMO_ACTIVITY: "off",
  };
  const restart = bash("systemctl --user restart temmo-runner");
  const denied = subagentDenial("claude", SERVICE_CONTROL_DENIED);
  assert.deepEqual((await runHook(["--read-gate", "--host", "claude"], restart, { ...env, [MANAGED_ENV]: "1" })).json, denied);
  assert.deepEqual((await runHook(["--read-gate", "--host", "claude"], bash("temmo deploy"), { ...env, TEMMO_OWNED: "claude" })).json, denied);
  assert.deepEqual((await runHook(["--read-gate", "--host", "claude"], restart, env)).json, {});
});
