// A thread whose session waits on the operator sits in Needs you at the top, whatever its pin or stored status, until answered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GROUPS, needsYou, threadGroups } from "../web/lib/thread-groups.ts";

const NOW = 1_800_000_000_000;
const idle = { id: "codex#0000000000000001", online: true };
const asked = { id: "claude#0000000000000002", online: true, pending: [{ kind: "Question", blocking: false }] };
const limited = { id: "claude#0000000000000003", online: true, pending: [{ kind: "Approval", blocking: true, approval: { tool: "usage_limit" } }] };
const asker = { id: "claude#0000000000000004", online: true };
const expired = { id: "claude#0000000000000005", online: true, pending: [{ blocking: false, expiresAt: NOW - 1 }] };
const grouped = (threads, agents, tasks) =>
  Object.fromEntries(Object.entries(threadGroups(threads, agents, NOW, tasks)).filter(([, rows]) => rows.length).map(([id, rows]) => [id, rows.map(row => row.id)]));

test("Needs you is the first group", () => {
  assert.deepEqual(GROUPS[0], ["waiting", "Needs you"]);
});

test("needsYou covers an open question, an approval or limit card, and an unanswered task question", () => {
  assert.equal(needsYou(idle, [], NOW), false);
  assert.equal(needsYou(asked, [], NOW), true, "a non-important ask_question still waits on the operator");
  assert.equal(needsYou(limited, [], NOW), true);
  assert.equal(needsYou(expired, [], NOW), false);
  assert.equal(needsYou(asker, [{ question: { by: asker.id } }], NOW), true);
  assert.equal(needsYou(asker, [{ owner: asker.id, status: "blocked", question: { by: "claude#00000000000000ff" } }], NOW), true);
  assert.equal(needsYou(asker, [{ question: { by: asker.id, answer: "yes" } }], NOW), false, "answered");
});

test("a waiting thread leaves pinned, snoozed and archived for Needs you, and goes back once answered", () => {
  const threads = [
    { id: "th_pin", status: "active", pinned: true, sessions: [asked.id] },
    { id: "th_snooze", status: "snoozed", sessions: [limited.id] },
    { id: "th_task", status: "archived", sessions: [asker.id] },
    { id: "th_idle", status: "active", sessions: [idle.id] },
  ];
  const tasks = [{ id: "t1", status: "blocked", question: { by: asker.id } }];
  const waiting = grouped(threads, [idle, asked, limited, asker], tasks);
  assert.deepEqual(waiting.waiting?.sort(), ["th_pin", "th_snooze", "th_task"]);
  assert.deepEqual(threadGroups(threads, [idle, asked, limited, asker], NOW, tasks).waiting.map(row => row.shown), ["waiting", "waiting", "waiting"]);
  const answered = grouped(threads, [idle, { ...asked, pending: [] }, { ...limited, pending: [] }, asker], [{ ...tasks[0], question: { by: asker.id, answer: "go" } }]);
  assert.deepEqual(answered, { pinned: ["th_pin"], active: ["th_idle"], snoozed: ["th_snooze"], archived: ["th_task"] });
});
