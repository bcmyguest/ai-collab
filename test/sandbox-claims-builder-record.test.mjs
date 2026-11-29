// A builder record settles its own work (lib/builder/settle.ts) in a sandbox the builder supervisor owns, so a
// session adapter must neither claim it on restore nor land it on release. Both adapters share that filter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeSandbox } from "../runner/adapters/cli-sandbox.ts";
import openCodeAdapter from "../runner/adapters/opencode.ts";
import { harnessSandboxName, opencodeSandboxName } from "../lib/sandbox.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
const FORWARD = path.join(HERE, "helpers", "fake-openshell-forward.mjs");
const SERVE = path.join(HERE, "helpers", "fake-opencode-serve.mjs");
for (const file of [OPENSHELL, FORWARD, SERVE]) chmodSync(file, 0o755);
const CLAUDE_BOX = harnessSandboxName("claude", "demo");
const OC_BOX = opencodeSandboxName("demo");
const BUILDER = { builder: "b-abc123" };

// A host git worktree and the fake openshell's env; the fake keeps each sandbox under home/sandboxes.
function lab(prefix, openshell) {
  const home = tempDir(fileEnd, `ai-collab-${prefix}-builder-`);
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "host.txt"), "host\n");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), AI_COLLAB_OPENSHELL_BIN: openshell,
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  return { home, root, env };
}

const boxOf = (t, name, ...rest) => path.join(t.home, "sandboxes", name, ...rest);
const sandboxes = (t) => JSON.parse(readFileSync(t.env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes;
const ctx = () => ({ events: [], logs: [], emit: () => {}, log: () => {}, signal: new AbortController().signal });

function claudeLab() {
  const t = lab("claude", OPENSHELL);
  const claude = path.join(t.home, "claude-2.1.0");
  writeFileSync(claude, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  t.env.AI_COLLAB_CLAUDE_BIN = claude;
  return t;
}

function ocLab() {
  const t = lab("opencode", FORWARD);
  mkdirSync(path.join(t.home, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(t.home, ".config", "opencode", "opencode.json"), "{}");
  t.env.AI_COLLAB_OPENCODE_BIN = SERVE;
  return t;
}

const ocOptions = (t) => ({ project: "demo", cwd: t.root, place: "openshell", permissionMode: "full-access", permission: { autoReply: ["*"] }, model: "halogen/x", env: t.env });

test("a Claude restored record with a builder is neither claimed nor landed", async () => {
  const t = claudeLab();
  await createClaudeSandbox({ env: t.env }).open({ project: "demo", cwd: t.root, home: t.home, log: () => {} });
  writeFileSync(boxOf(t, CLAUDE_BOX, "work", "repo", "builder.txt"), "the builder settles this itself\n");
  const record = { address: "claude#abc", project: "demo", cwd: t.root, place: "openshell", status: "idle", ...BUILDER };
  const restarted = createClaudeSandbox({ env: t.env });
  restarted.restore(record);
  assert.equal(await restarted.release(record), true);
  assert.equal(existsSync(path.join(t.root, "builder.txt")), false, "the builder's work is not landed by the session adapter");
  assert.ok(sandboxes(t).some((s) => s.name === CLAUDE_BOX), "the builder's sandbox is not deleted by the session adapter");
});

test("a Claude restored record without a builder is claimed, landed and deleted (control)", async () => {
  const t = claudeLab();
  await createClaudeSandbox({ env: t.env }).open({ project: "demo", cwd: t.root, home: t.home, log: () => {} });
  writeFileSync(boxOf(t, CLAUDE_BOX, "work", "repo", "loose.txt"), "session work\n");
  const record = { address: "claude#abc", project: "demo", cwd: t.root, place: "openshell", status: "idle" };
  const restarted = createClaudeSandbox({ env: t.env });
  restarted.restore(record);
  assert.equal(await restarted.release(record), true);
  assert.equal(readFileSync(path.join(t.root, "loose.txt"), "utf8"), "session work\n");
  assert.deepEqual(sandboxes(t), []);
});

test("an OpenCode restored record with a builder is neither claimed nor landed", async () => {
  const t = ocLab();
  const before = openCodeAdapter({ env: t.env });
  await before.open(ocOptions(t), ctx());
  writeFileSync(boxOf(t, OC_BOX, "work", "repo", "builder.txt"), "the builder settles this itself\n");
  await before.shutdown();
  const record = { address: "opencode#abc", project: "demo", cwd: t.root, place: "openshell", status: "idle", ...BUILDER };
  const restarted = openCodeAdapter({ env: t.env });
  restarted.restore(record);
  assert.equal(await restarted.release(record), true);
  assert.equal(existsSync(path.join(t.root, "builder.txt")), false, "the builder's work is not landed by the session adapter");
  assert.ok(sandboxes(t).some((s) => s.name === OC_BOX), "the builder's sandbox is not deleted by the session adapter");
  await restarted.shutdown();
});

test("an OpenCode restored record without a builder is claimed, landed and deleted (control)", async () => {
  const t = ocLab();
  const before = openCodeAdapter({ env: t.env });
  await before.open(ocOptions(t), ctx());
  writeFileSync(boxOf(t, OC_BOX, "work", "repo", "loose.txt"), "session work\n");
  await before.shutdown();
  const record = { address: "opencode#abc", project: "demo", cwd: t.root, place: "openshell", status: "idle" };
  const restarted = openCodeAdapter({ env: t.env });
  restarted.restore(record);
  assert.equal(await restarted.release(record), true);
  assert.equal(readFileSync(path.join(t.root, "loose.txt"), "utf8"), "session work\n");
  assert.deepEqual(sandboxes(t), []);
  await restarted.shutdown();
});
