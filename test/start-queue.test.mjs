// The durable start queue (lib/start-queue.ts): a start over its concurrency.starts limit waits instead of failing, runs
// when a slot frees, and keeps its place across a runner restart. With no limit set, starts behave as before.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FAKE_OPENSHELL, gitRepo } from "./helpers/runner-ctx.mjs";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { createStartQueue, limitKeys } from "../lib/start-queue.ts";
import { createRunner } from "../runner/runner.ts";
import { route } from "../runner/control.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("limit keys: the harness, and harness:model only when a model is named and limited", () => {
  const limits = { codex: 2, "codex:gpt-6": 1, claude: 1 };
  assert.deepEqual(limitKeys(limits, "codex", "gpt-6"), ["codex", "codex:gpt-6"]);
  assert.deepEqual(limitKeys(limits, "codex"), ["codex"]);
  assert.deepEqual(limitKeys(limits, "pi", "x"), []);
});

test("the queue admits in order, holds a later start behind an earlier one on its key, and counts a reservation until handoff", async () => {
  const live = new Map([["codex", 1]]);
  const admitted = [];
  const q = createStartQueue({ limits: () => ({ codex: 1 }), inUse: (key) => live.get(key) ?? 0, onAdmit: (id) => admitted.push(id) });
  q.open();
  const input = (at, harness = "codex") => ({ request: { project: "demo", harness }, harness, queuedAt: at });
  assert.deepEqual(q.waitsOn("codex"), ["codex"]);
  assert.deepEqual(q.waitsOn("claude"), [], "a harness with no limit never waits");
  const signal = new AbortController().signal;
  const first = q.wait("a", input(1), signal);
  const second = q.wait("b", input(2), signal);
  assert.deepEqual(q.list().map((e) => [e.id, e.state, e.position]), [["a", "waiting", 1], ["b", "waiting", 2]]);
  live.set("codex", 0);
  q.pump();
  await first;
  assert.deepEqual(admitted, ["a"], "one slot admits one start; its reservation holds the slot");
  q.handoff("a");
  live.set("codex", 1);
  q.drop("a");
  assert.deepEqual(admitted, ["a"], "b still waits while a's session is live");
  live.set("codex", 0);
  q.pump();
  await second;
  assert.deepEqual(admitted, ["a", "b"]);
});

test("a closed queue admits nothing until open, so recovered starts keep their order", async () => {
  const q = createStartQueue({ limits: () => ({ codex: 1 }), inUse: () => 0 });
  const signal = new AbortController().signal;
  q.expect("old", { request: { project: "demo" }, harness: "codex", queuedAt: 1 });
  let newer = false;
  const late = q.wait("new", { request: { project: "demo" }, harness: "codex", queuedAt: 2 }, signal).then(() => { newer = true; });
  q.open();
  assert.equal(q.list()[0].state, "admitted", "the older start gets the one slot");
  assert.equal(newer, false);
  q.handoff("old");
  q.drop("old");
  await late;
  assert.equal(newer, true);
});

test("a cancelled wait leaves the queue", async () => {
  const q = createStartQueue({ limits: () => ({ codex: 1 }), inUse: () => 1 });
  q.open();
  const ctrl = new AbortController();
  const waiting = q.wait("a", { request: { project: "demo" }, harness: "codex", queuedAt: 1 }, ctrl.signal);
  ctrl.abort("cancel");
  await assert.rejects(waiting);
  assert.deepEqual(q.list(), []);
});

// A throwaway HOME with projects.json and a state dir, as test/runner-spawn.test.mjs sets up; defaults is defaults.json.
function setup(t, fake, defaults) {
  const home = tempDir(fileEnd, "temmo-start-queue-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "demo");
  mkdirSync(root);
  gitRepo(root);
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  if (defaults) writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), JSON.stringify(defaults));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo", TEMMO_PEER: "runner", TEMMO_PEERS: "codex,claude,operator,runner",
    TEMMO_STATE_DIR: path.join(home, "state"), TEMMO_OPENSHELL_BIN: FAKE_OPENSHELL, TEMMO_TIMEOUT_MS: "2000",
  };
  const cfg = loadConfig(env, { cwd: root });
  assert.equal(cfg.enabled, true, cfg.reason);
  return { env, cfg, db: path.join(home, "state", "runner.db") };
}

const makeRunner = (ctx) => {
  const adapter = createFakeAdapter({ harness: "codex", capabilities: { places: ["folder", "worktree", "openshell"], openshellStarts: true } });
  return createRunner({ projects: [ctx.cfg], adapters: new Map([[adapter.harness, adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: false });
};
const startInput = (prompt) => ({ project: "demo", harness: "codex", prompt, place: "folder" });
const liveOf = (runner) => runner.list().filter((s) => s.status !== "ended");

async function withQueue(t, defaults) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(t, fake, defaults);
  const runner = makeRunner(ctx);
  await runner.boot();
  t.after(() => runner.stop());
  return { ctx, runner };
}

test("a start over its harness limit waits in the queue, then runs when a slot frees", async (t) => {
  const { runner } = await withQueue(t, { concurrency: { starts: { codex: 1 } } });
  const first = await runner.start(startInput("first"));
  assert.equal(first.status, "started");
  const queued = await runner.start(startInput("second"));
  assert.equal(queued.status, "queued", "no 429: the start waits");
  assert.deepEqual(queued.waitingOn, ["codex"]);
  assert.match(queued.detail, /codex is at its limit of 1/);
  const [waiting] = (await runner.queuedStarts()).starts;
  assert.deepEqual([waiting.id, waiting.state, waiting.harness, waiting.waitingOn], [queued.queueId, "waiting", "codex", ["codex"]]);
  assert.equal(liveOf(runner).length, 1, "the queued start opened nothing while the slot was taken");
  await runner.close(first.session);
  const second = await until(() => liveOf(runner).find((s) => s.session !== first.session), "the queued start to open");
  assert.ok(second.session.startsWith("codex#"));
  await until(async () => (await runner.queuedStarts()).starts.length === 0, "the queue to empty");
  assert.equal(liveOf(runner).length, 1, "never more than the limit live");
});

test("the control route answers 202 for a queued start, lists it, and cancels a waiting one", async (t) => {
  const { runner } = await withQueue(t, { concurrency: { starts: { codex: 1 } } });
  const url = (p) => new URL(`http://runner.invalid${p}`);
  const [created] = await route(runner, "POST", url("/v1/sessions"), startInput("first"));
  assert.equal(created, 201);
  const [status, body] = await route(runner, "POST", url("/v1/sessions"), startInput("second"));
  assert.deepEqual([status, body.status], [202, "queued"]);
  const [, listed] = await route(runner, "GET", url("/v1/start-queue"), {});
  assert.deepEqual(listed.starts.map((s) => s.id), [body.queueId]);
  const [cancelled, out] = await route(runner, "DELETE", url(`/v1/start-queue/${body.queueId}`), {});
  assert.deepEqual([cancelled, out.status], [200, "cancelled"]);
  assert.deepEqual((await runner.queuedStarts()).starts, []);
});

test("the queue survives a runner restart: a start queued before it runs after it, once a slot frees", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(t, fake, { concurrency: { starts: { codex: 1 } } });
  const before = makeRunner(ctx);
  await before.boot();
  const first = await before.start(startInput("first"));
  const queued = await before.start(startInput("queued before the restart"));
  assert.equal(queued.status, "queued");
  await until(async () => (await before.queuedStarts()).starts[0]?.state === "waiting", "the queued workflow to wait");
  await before.stop();

  const after = makeRunner(ctx);
  await after.boot();
  t.after(() => after.stop());
  const [waiting] = (await after.queuedStarts()).starts;
  assert.equal(waiting?.id, queued.queueId, "the waiting start is back in the queue");
  assert.equal(waiting.state, "waiting", "the recovered session still holds the slot");
  assert.deepEqual(liveOf(after).map((s) => s.session), [first.session]);
  await after.close(first.session);
  const opened = await until(() => liveOf(after).find((s) => s.session !== first.session), "the queued start to open after the restart");
  assert.ok(opened.session.startsWith("codex#"));
  await until(async () => (await after.queuedStarts()).starts.length === 0, "the queue to empty");
});

test("with no concurrency key set, starts never queue", async (t) => {
  const { runner } = await withQueue(t, null);
  const replies = [await runner.start(startInput("one")), await runner.start(startInput("two")), await runner.start(startInput("three"))];
  assert.deepEqual(replies.map((r) => r.status), ["started", "started", "started"]);
  assert.deepEqual((await runner.queuedStarts()).starts, []);
});

test("concurrency.teamRuns caps unsettled top-level team runs in a project with a 429", async (t) => {
  const { ctx, runner } = await withQueue(t, { concurrency: { teamRuns: 1 } });
  const runs = path.join(ctx.env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(runs, { recursive: true });
  writeFileSync(path.join(runs, "fac0001.json"), JSON.stringify({ id: "fac0001", pattern: "factory", task: "t", status: "running", active: "pm", startedAt: Date.now(), definition: { roles: [{ id: "pm" }], handoffs: [] }, sessions: {}, instances: {}, live: [] }));
  await assert.rejects(runner.startPattern({ project: "demo", name: "factory", task: "another" }), (error) => error.status === 429 && /concurrency.teamRuns limit of 1/.test(error.message));
});
