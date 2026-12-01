// The permission an unattended Claude start takes (docs/configuration.md claudePermissionMode): a chat tag start on the
// host runs in auto unless defaults.json names a mode, and a Claude CLI start in OpenShell runs with approvals off.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { startSession } from "../lib/sessions/launch.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8798";
const THREAD = "th_" + "1".padStart(16, "0");
const ID = "44444444-2222-4333-8444-555555555555";
// Fake executable: records its argv and prints a Claude background-session id line.
const FAKE = (name) => `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.FAKE_RECORD + "/${name}.jsonl", JSON.stringify(process.argv.slice(2)) + "\\n");
console.log("Started background session ${ID}");
`;

/** A project with claude installed and a thread on a worktree under it; defaults.json written when given. */
async function world(t, defaults) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-tag-perm-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "claude"), "#!/bin/sh\nexit 0\n");
  chmodSync(path.join(bin, "claude"), 0o755);
  const root = path.join(home, "project");
  const worktree = path.join(root, ".claude", "worktrees", "wt-tag");
  mkdirSync(worktree, { recursive: true });
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "ai-collab"), { recursive: true });
  writeFileSync(path.join(xdg, "ai-collab", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  if (defaults) writeFileSync(path.join(xdg, "ai-collab", "defaults.json"), JSON.stringify(defaults));
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), AI_COLLAB_PEERS: "claude", XDG_CONFIG_HOME: xdg }),
    HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), AI_COLLAB_SCOPE: "off", AI_COLLAB_UI_ORIGIN: "x",
  };
  const thread = { id: THREAD, project: "demo", title: "Tagged work", worktree, branch: "feat/tag", status: "active", sessions: [] };
  const store = {
    list: async () => [thread], get: async () => thread, sync: async () => ({ assigned: [], created: 0 }),
    create: async () => thread, moveSession: async () => thread,
  };
  const starts = [];
  const ui = createUi({
    cfg: loadConfig(env), env, threadClient: () => store,
    start: async (_cfg, options) => { starts.push(options); return { status: "started", detail: "claude started", session: "claude#52ac1bb835c92ab4" }; },
  });
  t.after(() => ui.close());
  await ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }),
  }), "thread");
  const send = (body) => ui.handle(new Request(`${base}/api/send`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: "all", body, thread: THREAD }),
  }), "send").then((r) => r.json());
  return { send, starts };
}

test("an @claude:model tag in a thread starts Claude in auto when defaults.json names no permission mode", async (t) => {
  const { send, starts } = await world(t);
  const sent = await send("@claude:opus review the branch");
  assert.match(sent.detail, /starting a new session/);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].model, "opus");
  assert.equal(starts[0].claudePermission, "auto");
});

test("a configured claudePermissionMode still decides a tag start's mode", async (t) => {
  const { send, starts } = await world(t, { claudePermissionMode: "acceptEdits" });
  await send("@claude review the branch");
  assert.equal(starts.length, 1);
  assert.equal(starts[0].claudePermission, undefined, "startSession reads the configured mode itself");
});

test("a Claude CLI start in OpenShell runs with bypassPermissions", async (t) => {
  const home = tempDir({ after }, "ai-collab-openshell-perm-");
  const bin = path.join(home, "bin");
  const record = path.join(home, "record");
  const root = path.join(home, "project");
  for (const dir of [bin, record, root, path.join(home, ".config", "ai-collab")]) mkdirSync(dir, { recursive: true });
  for (const name of ["claude", "openshell"]) {
    writeFileSync(path.join(bin, name), FAKE(name));
    chmodSync(path.join(bin, name), 0o755);
  }
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = { HOME: home, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_RECORD: record, AI_COLLAB_OPENSHELL_SANDBOX: "dev-box", AI_COLLAB_SCOPE: "off" };
  const result = await startSession({ project: "demo", stateDir: path.join(home, "state"), peers: [] }, { harness: "claude", prompt: "hi", place: "openshell", env });
  assert.equal(result.status, "started", result.detail);
  const [argv] = readFileSync(path.join(record, "openshell.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(argv.slice(argv.indexOf("--") + 1), ["claude", "--bg", "--permission-mode", "bypassPermissions", "hi"]);
});
