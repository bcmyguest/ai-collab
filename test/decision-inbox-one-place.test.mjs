// The Decision inbox is the one place to answer: it lists task questions next to agent prompts, while the task board and
// Home only point to it. The snapshot carries task questions as taskDecisions.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test, after } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadProjects } from "../lib/config.ts";
import { addTask, askTask, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { createUi } from "../web/server/ui.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { stateWhere } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const require = createRequire(import.meta.url);
await swc.loadBindings();
async function load(file, dependencies) {
  const { code } = await swc.transform(readFileSync(new URL(file, import.meta.url), "utf8"), {
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" },
  });
  const exports = {};
  new Function("require", "exports", code)(id => dependencies[id] ?? require(id), exports);
  return exports;
}
const { DecisionQueue } = await load("../web/app/decisions.jsx", {
  "@/components/ui/button": { Button: "button" },
  "@/lib/task-board": { ageOf: () => "just now" },
  "@/lib/task-tags": { taskLink: (project, id) => "#" + project + "/" + id },
  "@/lib/selection": { selectionHash: () => "" },
  "./cards": { LegacyQuestionCard: ({ body }) => body, LegacyApprovalCard: ({ approval }) => approval.summary, SuspensionCard: () => "suspended" },
});
const { TaskBoard } = await load("../web/app/tasks.jsx", {
  "@/components/ui/badge": { Badge: ({ children }) => createElement("span", null, children) },
  "@/components/ui/button": { Button: ({ children, ...props }) => createElement("button", props, children) },
  "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  "@/lib/view-memory": { views: new Map() },
  "@/lib/task-board": {
    ageOf: () => "just now", boardClock: () => 1, columnsOf: list => [["open", list]], countsOf: () => ({}),
    COLUMNS: ["open"], FILTERS: ["all"], statusLabel: s => s,
  },
  "../../lib/task-order.mjs": { priorityOf: task => task.priority ?? "P2", sortTasks: list => list },
  "./outcomes": { OutcomeCards: () => null },
  "./task-graph": { TaskGraph: () => null },
});

const asked = { id: "alpha", title: "Alpha", status: "open", blockers: [], question: { text: "Ship it?", by: "claude#aabbccddeeff0011", at: 1000, options: ["Yes", "No"] } };

test("the inbox renders a task question with its answer card beside an agent question", () => {
  const html = renderToStaticMarkup(createElement(DecisionQueue, {
    now: 2000, seen: new Set(), action: () => {}, openTask: () => {},
    TaskQuestionCard: ({ task }) => createElement("p", { "data-task-card": task.id }, task.question.text),
    decisions: [
      { project: "demo", key: "q1", kind: "Question", from: "codex#1111222233334444", body: "Merge now?", time: 1 },
      { project: "demo", key: "task:alpha", kind: "TaskQuestion", from: asked.question.by, time: 1, body: "Ship it?", taskRow: asked,
        task: { id: "alpha", title: "Alpha", priority: "P2" } },
    ],
  }));
  assert.match(html, /aria-label="Decision inbox"/);
  assert.match(html, /Waiting on you · 2/);
  assert.match(html, /data-task-card="alpha"[^>]*>Ship it\?/);
  assert.match(html, /Merge now\?/);
  assert.equal((html.match(/>Skip</g) || []).length, 1, "a task question skips from its own card, not the row");
});

test("the task board points to the inbox instead of answering a task question in place", () => {
  const link = (count, label) => createElement("a", { "data-link": count }, label);
  const html = renderToStaticMarkup(createElement(TaskBoard, { project: "demo", board: { tasks: [asked] }, now: 1, linkDecisions: link,
    open: () => {}, compose: () => {}, inspect: () => {}, move: () => {} }));
  assert.match(html, /data-link="1"[^>]*>1 task waits on your answer/);
  assert.doesNotMatch(html, /Needs your decision/);
  assert.doesNotMatch(html, />Decide</);
  const detail = renderToStaticMarkup(createElement(TaskBoard, { project: "demo", board: { tasks: [asked] }, now: 1, taskId: "alpha", linkDecisions: link,
    open: () => {}, compose: () => {}, inspect: () => {}, move: () => {}, back: () => {} }));
  assert.match(detail, /This task waits on your answer/);
  assert.doesNotMatch(detail, />Decide</);
});

test("every snapshot carries open task questions as taskDecisions, and an answer clears them", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir({ after }, "temmo-one-place-");
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(path.join(home, "project"));
  writeFileSync(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ root: path.join(home, "project"), project: "demo", url: fake.url, peers: "claude" }]));
  const env = { HOME: home, PATH: process.env.PATH, XDG_DATA_HOME: path.join(home, "data"), TEMMO_STATE_DIR: path.join(home, "state") };
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "alpha", title: "Alpha" }, 1);
  addTask(doc, { id: "beta", title: "Beta" }, 1);
  askTask(doc, "alpha", { text: "Ship it?", options: ["Yes", "No"], by: "claude#aabbccddeeff0011" }, 2000);
  writeStore(taskStoreFile("demo", env), doc);
  const ui = createUi({ projects: loadProjects(env, { host: "operator" }), env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  const data = await stateWhere(ui, "view=home", d => d.taskDecisions?.length === 1, ctrl.signal);
  const [item] = data.taskDecisions;
  assert.deepEqual([item.kind, item.key, item.project, item.task.id, item.body, item.from], ["TaskQuestion", "task:alpha", "demo", "alpha", "Ship it?", "claude#aabbccddeeff0011"]);
  assert.equal(item.taskRow.question.options.length, 2);
  const base = "http://127.0.0.1:8795";
  const res = await ui.handle(new Request(base + "/api/decide", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ project: "demo", id: "alpha", answer: "Yes" }) }), "decide");
  assert.equal(res.status, 201);
  await stateWhere(ui, "view=home", d => d.taskDecisions?.length === 0, ctrl.signal);
});
