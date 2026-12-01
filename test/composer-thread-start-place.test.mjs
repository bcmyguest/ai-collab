// A composer start inside a thread takes the default place like a tag posted there (docs/threads.md): OpenShell on the
// thread's worktree with full access when the project and harness offer it, never a host worktree in supervised mode.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8799";
const THREAD = "th_0000000000000001";
const SESSION = "opencode#52ac1bb835c92ab4";

async function world(t, { startPlace } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-composer-thread-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  for (const name of ["opencode", "openshell"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const root = path.join(home, "project");
  mkdirSync(path.join(root, ".git"), { recursive: true });
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "ai-collab"), { recursive: true });
  writeFileSync(path.join(xdg, "ai-collab", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  if (startPlace) writeFileSync(path.join(xdg, "ai-collab", "defaults.json"), JSON.stringify({ startPlace }));
  const socket = path.join(home, "runner.sock");
  writeFileSync(socket, "");
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), AI_COLLAB_PEERS: "opencode", XDG_CONFIG_HOME: xdg }),
    HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    AI_COLLAB_SCOPE: "off", AI_COLLAB_UI_ORIGIN: "x", AI_COLLAB_RUNNER_SOCKET: socket,
  };
  const worktree = path.join(root, ".claude", "worktrees", "wt-thread");
  mkdirSync(worktree, { recursive: true });
  const thread = { id: THREAD, project: "demo", title: "Thread", worktree, branch: "feat/thread", status: "active", sessions: [] };
  const moves = [];
  const store = {
    thread, moves,
    list: async () => [thread],
    get: async (id) => { if (id !== THREAD) throw Object.assign(new Error("Unknown thread"), { status: 404 }); return thread; },
    sync: async () => ({ assigned: [], created: 0 }),
    create: async () => thread,
    moveSession: async (id, session) => { moves.push([id, session]); return thread; },
  };
  const starts = [];
  const runner = () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: SESSION } }; } });
  const ui = createUi({ cfg: loadConfig(env), env, runner, runnerStarts: true, threadClient: () => store, models: async () => ({ opencode: [] }) });
  t.after(() => ui.close());
  const post = (path_, body) => ui.handle(new Request(`${base}/api/${path_}`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), path_);
  await post("thread", { project: "demo", op: "list" });
  return { post, starts, store };
}

test("an OpenCode start in a thread runs in OpenShell on the thread's worktree and joins the thread", async (t) => {
  const { post, starts, store } = await world(t);
  const response = await post("start", { project: "demo", harness: "opencode", prompt: "continue", thread: THREAD });
  assert.equal(response.status, 201);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].harness, "opencode");
  assert.equal(starts[0].place, "openshell", "the default place, not a host worktree in supervised mode");
  assert.equal(starts[0].worktreePath, store.thread.worktree);
  assert.equal(starts[0].permissionMode, undefined, "OpenShell sets full access in the runner");
});

test("with startPlace folder a start in a thread still runs on the thread's worktree on the host", async (t) => {
  const { post, starts, store } = await world(t, { startPlace: "folder" });
  const response = await post("start", { project: "demo", harness: "opencode", prompt: "continue", thread: THREAD });
  assert.equal(response.status, 201);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].place, "worktree");
  assert.equal(starts[0].worktreePath, store.thread.worktree);
});
