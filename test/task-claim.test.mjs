// owner=you with status=building claims a task in one store write: two lanes or two factory runs never take the same task.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { TaskClaimedError, addTask, claimTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { updateTask } from "../lib/surfaces/task-view.ts";
import { tempDir } from "./helpers/tmp.mjs";

const A = "claude#0123456789abcdef";
const B = "claude#fedcba9876543210";

function doc() {
  const d = { v: 1, tasks: [] };
  addTask(d, { id: "ready", title: "Ready", status: "decided" }, 1);
  return d;
}

test("a claim sets owner and building; another owner's claim on a held task is refused", () => {
  const d = doc();
  const task = claimTask(d, "ready", A, 2);
  assert.deepEqual([task.owner, task.status, task.updated], [A, "building", 2]);
  assert.throws(() => claimTask(d, "ready", B, 3), (error) => error instanceof TaskClaimedError && /claimed by claude#0123456789abcdef \(building\)/.test(error.message));
  assert.equal(claimTask(d, "ready", A, 4).updated, 4, "the owner claiming again is fine");
  d.tasks[0].status = "review";
  assert.throws(() => claimTask(d, "ready", B, 5), TaskClaimedError);
});

test("a task whose owner let it go back to decided, or never held it, can be claimed", () => {
  const d = doc();
  claimTask(d, "ready", A, 2);
  d.tasks[0].status = "decided";
  assert.equal(claimTask(d, "ready", B, 3).owner, B);
});

function setup(t) {
  const home = tempDir(t, "temmo-claim-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state") };
  const file = taskStoreFile("demo", env);
  writeStore(file, doc());
  return { env, backend: createFileBackend(file) };
}

const cfgOf = (address) => ({ project: "demo", peer: address.split("#")[0], session: address.split("#")[1] });

test("task_update owner=you status=building is a claim; a refused one writes nothing", async (t) => {
  const { env, backend } = setup(t);
  await updateTask(cfgOf(A), { id: "ready", owner: A, status: "building" }, env);
  await assert.rejects(updateTask(cfgOf(B), { id: "ready", owner: B, status: "building", progress: "mine now" }, env), /claimed by claude#0123456789abcdef/);
  const stored = backend.get("ready");
  assert.deepEqual([stored.owner, stored.status, stored.progress.length], [A, "building", 0]);
});

test("setting owner to someone else is a reassignment, not a claim, and still works", async (t) => {
  const { env, backend } = setup(t);
  await updateTask(cfgOf(A), { id: "ready", owner: A, status: "building" }, env);
  await updateTask(cfgOf(A), { id: "ready", owner: B }, env);
  assert.equal(backend.get("ready").owner, B);
});

test("two claims racing on one task: exactly one wins", async (t) => {
  const { env, backend } = setup(t);
  const results = await Promise.allSettled([A, B].map((address) => updateTask(cfgOf(address), { id: "ready", owner: address, status: "building" }, env)));
  const won = results.filter((r) => r.status === "fulfilled");
  assert.equal(won.length, 1, results.map((r) => r.reason?.message).join("; "));
  assert.equal(backend.get("ready").owner, won[0].value.task.owner);
});
