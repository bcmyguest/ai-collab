// Where a chat tag start runs (docs/configuration.md startPlace, docs/threads.md): the tag start takes the project's
// default place (OpenShell when offered) instead of a hardcoded folder, and a tag posted inside a thread runs in the
// thread's worktree and joins that thread rather than opening a new one.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8798";
const ID = (n) => "th_" + String(n).padStart(16, "0");

/** A world whose project offers OpenShell: openshell on PATH and a runner socket present, no shared sandbox. */
async function world(t, { harnesses = ["pi", "codex"] } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "ai-collab-tag-place-");
  const bin = path.join(home, "bin");
  mkdirSync(bin);
  for (const name of [...harnesses.map((h) => (h === "cursor" ? "cursor-agent" : h)), "openshell"]) {
    writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(bin, name), 0o755);
  }
  const root = path.join(home, "project");
  mkdirSync(path.join(root, ".git"), { recursive: true }); // availablePlaces offers openshell for a git project with a runner
  const xdg = path.join(home, "config");
  mkdirSync(path.join(xdg, "ai-collab"), { recursive: true });
  writeFileSync(path.join(xdg, "ai-collab", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const stateDir = path.join(home, "state");
  const socket = path.join(home, "runner.sock");
  writeFileSync(socket, "");
  const env = {
    ...peerEnv(fake, { peer: "operator", stateDir, AI_COLLAB_PEERS: harnesses.join(","), XDG_CONFIG_HOME: xdg }),
    HOME: home, PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    AI_COLLAB_SCOPE: "off", AI_COLLAB_UI_ORIGIN: "x", AI_COLLAB_RUNNER_SOCKET: socket,
  };
  return { fake, env, cfg: loadConfig(env), root, home };
}

/** A thread store in memory: one thread on a worktree under the project, recording session moves. */
function threadStore(root) {
  const worktree = path.join(root, ".claude", "worktrees", "wt-tag");
  mkdirSync(worktree, { recursive: true });
  const thread = { id: ID(1), project: "demo", title: "Tagged work", worktree, branch: "feat/tag", status: "active", sessions: [] };
  const moves = [];
  return {
    thread, moves,
    list: async () => [thread],
    get: async (id) => { if (id !== thread.id) throw Object.assign(new Error("Unknown thread"), { status: 404 }); return thread; },
    sync: async () => ({ assigned: [], created: 0 }),
    create: async () => thread,
    moveSession: async (id, session) => { moves.push([id, session]); return thread; },
  };
}

const send = (ui, extra = {}) => (target, body) => ui.handle(new Request(`${base}/api/send`, {
  method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target, body, ...extra }),
}), "send").then((r) => r.json());

const runnerStarts = () => {
  const starts = [];
  return { starts, runner: () => ({ start: async (input) => { starts.push(input); return { status: 201, body: { status: "started", session: "pi#52ac1bb835c92ab4" } }; } }) };
};

test("an @pi tag start takes the default OpenShell place when the project offers it", async (t) => {
  const { env, cfg } = await world(t);
  const { starts, runner } = runnerStarts();
  const ui = createUi({ cfg, env, runner, models: async () => ({ pi: ["halogen/test-model"] }) });
  t.after(() => ui.close());

  const sent = await send(ui)("all", "@pi fix the flaky test");
  assert.match(sent.detail, /@pi starting a new session/);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].place, "openshell", "the tag start takes startPlace's default, not a hardcoded folder");
});

test("an @codex:model tag start with the OpenShell default goes to the runner in OpenShell", async (t) => {
  const { env, cfg } = await world(t);
  const { starts, runner } = runnerStarts();
  const ui = createUi({ cfg, env, runner, models: async () => ({ codex: ["gpt-5-codex"] }) });
  t.after(() => ui.close());

  const sent = await send(ui)("all", "@codex:gpt-5-codex build the header");
  assert.match(sent.detail, /@codex:gpt-5-codex starting a new session/);
  assert.equal(starts.length, 1, "an OpenShell start with no shared sandbox is runner-owned, as in the composer");
  assert.equal(starts[0].harness, "codex");
  assert.equal(starts[0].model, "gpt-5-codex");
  assert.equal(starts[0].place, "openshell");
});

test("every harness's tag start takes the OpenShell default, not the folder", async (t) => {
  for (const harness of ["claude", "codex", "cursor", "opencode", "pi"]) {
    const { env, cfg } = await world(t, { harnesses: ["claude", "codex", "cursor", "opencode", "pi"] });
    const { starts, runner } = runnerStarts();
    const ui = createUi({ cfg, env, runner, models: async () => ({}) });
    t.after(() => ui.close());

    const sent = await send(ui)("all", `@${harness} do the work`);
    assert.match(sent.detail, new RegExp(`@${harness} starting a new session`), harness + " tag start accepted");
    assert.equal(starts.length, 1, harness);
    assert.equal(starts[0].harness, harness);
    assert.equal(starts[0].place, "openshell", `@${harness} takes the OpenShell default (operator: all harnesses, no exceptions)`);
  }
});

test("a tag posted in a thread runs in the thread's worktree and joins the thread", async (t) => {
  const { env, cfg } = await world(t);
  const store = threadStore(path.join(env.HOME, "project"));
  const { starts, runner } = runnerStarts();
  const ui = createUi({ cfg, env, runner, threadClient: () => store, models: async () => ({ pi: [] }) });
  t.after(() => ui.close());
  // The thread list must load once before a claim attaches a session (web/server/threads.ts available flag).
  await ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }),
  }), "thread");

  const sent = await send(ui, { thread: ID(1) })("all", "@pi continue this thread");
  assert.match(sent.detail, /@pi starting a new session/);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].place, "worktree", "the session runs in the thread's worktree");
  assert.equal(starts[0].worktreePath, store.thread.worktree);
  assert.deepEqual(store.moves, [[ID(1), "pi#52ac1bb835c92ab4"]], "the started session joins the thread it was tagged from");
});

test("a CLI tag start from a thread runs at the thread's folder and joins the thread", async (t) => {
  const { env, cfg } = await world(t, { harnesses: ["claude"] });
  const store = threadStore(path.join(env.HOME, "project"));
  const starts = [];
  const ui = createUi({
    cfg, env, threadClient: () => store,
    start: async (_cfg, options) => { starts.push(options); return { status: "started", detail: "claude started", session: "claude#52ac1bb835c92ab4" }; },
  });
  t.after(() => ui.close());
  await ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }),
  }), "thread");

  const sent = await send(ui, { thread: ID(1) })("all", "@claude continue this thread");
  assert.match(sent.detail, /@claude starting a new session/);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].place, "folder", "a start in a thread runs in the thread's worktree as a folder start");
  assert.equal(starts[0].origin, store.thread.worktree);
  assert.deepEqual(store.moves, [[ID(1), "claude#52ac1bb835c92ab4"]]);
});

test("a tag start naming an unknown thread is refused and starts nothing", async (t) => {
  const { fake, env, cfg } = await world(t);
  const store = threadStore(path.join(env.HOME, "project"));
  const { starts, runner } = runnerStarts();
  const ui = createUi({ cfg, env, runner, threadClient: () => store, models: async () => ({ pi: [] }) });
  t.after(() => ui.close());
  await ui.handle(new Request(`${base}/api/thread`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ project: "demo", op: "list" }),
  }), "thread");

  const sent = await send(ui, { thread: ID(9) })("all", "@pi hello");
  assert.doesNotMatch(String(sent.detail || ""), /starting a new session/);
  assert.equal(starts.length, 0, "a start never runs on a thread that does not exist");
  const notes = fake.state.publishes.filter((p) => p.topic === "ai-collab-demo--to--all").map((p) => parseWireEnvelope(p.message)).filter((e) => e?.system === true);
  assert.ok(notes.some((e) => /did not start.*thread/i.test(e.body)), "the refusal is visible in the chat");
});
