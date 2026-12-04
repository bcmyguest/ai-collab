import { test } from "node:test";
import assert from "node:assert/strict";
import { listTasks } from "../lib/surfaces/task-view.ts";

const task = (id, status, extra = {}) => ({ id, title: `T ${id}`, status, blockers: [], progress: [], created: 1, updated: 1, ...extra });
const store = [
  task("shipped", "done", { detail: "phone loop" }),
  task("phone-ui", "open", { detail: "redesign the phone inbox", priority: "P1" }),
  task("runner", "decided", { detail: "runner restart", review: { commit: "abc" }, progress: [{ at: 1, by: "x", text: "x".repeat(400) }] }),
  task("ask", "open", { question: { text: "Which UI?", options: [] } }),
];

test("a plain list skips done tasks and returns compact rows", () => {
  const { tasks, total } = listTasks(store, {});
  assert.deepEqual(tasks.map((t) => t.id), ["phone-ui", "runner", "ask"].sort((a, b) => tasks.findIndex((t) => t.id === a) - tasks.findIndex((t) => t.id === b)));
  assert.equal(total, 3);
  assert.ok(!tasks.some((t) => t.id === "shipped"));
  const runner = tasks.find((t) => t.id === "runner");
  assert.equal(runner.detail, undefined);
  assert.equal(runner.review, true);
  assert.equal(runner.last.length, 160);
  assert.equal(tasks.find((t) => t.id === "ask").asks, "Which UI?");
});

test("query matches every word across id, title and detail; done only on request", () => {
  assert.deepEqual(listTasks(store, { query: "phone" }).tasks.map((t) => t.id), ["phone-ui"]);
  assert.deepEqual(listTasks(store, { query: "phone", include_done: true }).tasks.map((t) => t.id).sort(), ["phone-ui", "shipped"]);
  assert.deepEqual(listTasks(store, { query: "phone redesign" }).tasks.map((t) => t.id), ["phone-ui"]);
  assert.deepEqual(listTasks(store, { status: "done" }).tasks.map((t) => t.id), ["shipped"]);
});

test("limit caps rows and total keeps the match count", () => {
  const { tasks, total } = listTasks(store, { limit: 1 });
  assert.equal(tasks.length, 1);
  assert.equal(total, 3);
});

test("ids return full tasks, done ones included", () => {
  const { tasks } = listTasks(store, { ids: ["shipped", "runner"] });
  assert.deepEqual(tasks.map((t) => t.id).sort(), ["runner", "shipped"]);
  assert.equal(tasks.find((t) => t.id === "runner").detail, "runner restart");
  assert.deepEqual(tasks.find((t) => t.id === "runner").review, { commit: "abc" });
});
