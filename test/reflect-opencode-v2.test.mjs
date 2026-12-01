import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDir } from "./helpers/tmp.mjs";
import { digestOpencodeText } from "../lib/reflect.ts";

const ID = "ses_dd0d74bfaffeoAvbA0JSjydh7G";

function store(t) {
  const data = tempDir(t, "reflect-opencode-");
  mkdirSync(join(data, "opencode"), { recursive: true });
  const db = new DatabaseSync(join(data, "opencode", "opencode.db"));
  db.exec(`
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
    create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
    create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);
  `);
  return { env: { XDG_DATA_HOME: data }, db };
}

// OpenCode 2.x keeps a session's turns in session_message: user rows carry text, assistant rows a content list of
// reasoning, text and tool parts. The 1.x message and part tables stay in the file but hold no new sessions.
test("an OpenCode 2.x session digests from session_message: prompts, replies, failed tools and nonzero exits", (t) => {
  const { env, db } = store(t);
  const add = db.prepare("insert into session_message (id, session_id, type, seq, time_created, time_updated, data) values (?, ?, ?, ?, 0, 0, ?)");
  const rows = [
    ["user", { text: "Fix the reply to operator tool" }],
    ["assistant", { content: [
      { type: "reasoning", text: "private chain of thought" },
      { type: "text", text: "Looking at the MCP config first." },
      { type: "tool", name: "shell", state: { status: "completed", input: { command: "npm test" }, metadata: { exit: 1 }, content: [{ type: "text", text: "1 failing" }] } },
      { type: "tool", name: "shell", state: { status: "error", input: {}, error: { type: "permission.rejected", message: "This non-interactive run cannot ask the user for permission" } } },
      { type: "tool", name: "read", state: { status: "completed", input: {}, metadata: {} } },
    ] }],
    ["idle", { outcome: "succeeded" }],
    ["synthetic", { text: "The operator answered your question: Tool missing for a harness" }],
    ["compaction", { summary: "## Objective\n- a summary the harness wrote" }],
    ["assistant", { content: [{ type: "text", text: "Fixed: the tool is registered for OpenCode." }] }],
  ];
  rows.forEach(([type, data], i) => add.run(`m${i}`, ID, type, i, JSON.stringify(data)));
  add.run("other", "ses_other", "user", 0, JSON.stringify({ text: "another session" }));
  db.close();

  const digest = digestOpencodeText(ID, env);
  const lines = digest.split("\n");
  assert.equal(lines[0], "operator: Fix the reply to operator tool");
  assert.ok(lines.includes("assistant: Looking at the MCP config first."), digest);
  assert.ok(lines.includes("tool error: shell exited 1"), digest);
  assert.ok(lines.some((l) => l.startsWith("tool error: shell This non-interactive run")), digest);
  assert.ok(lines.includes("tool: read"), digest);
  assert.ok(lines.includes("operator: The operator answered your question: Tool missing for a harness"), digest);
  assert.ok(lines.at(-1).endsWith("Fixed: the tool is registered for OpenCode."), digest);
  assert.doesNotMatch(digest, /chain of thought|a summary the harness wrote|another session/);
});

test("an OpenCode 1.x session still digests from the message and part tables", (t) => {
  const { env, db } = store(t);
  db.prepare("insert into message values (?, ?, 0, 0, ?)").run("msg1", ID, JSON.stringify({ role: "user" }));
  db.prepare("insert into message values (?, ?, 1, 1, ?)").run("msg2", ID, JSON.stringify({ role: "assistant" }));
  db.prepare("insert into part values (?, ?, ?, 0, 0, ?)").run("p1", "msg1", ID, JSON.stringify({ type: "text", text: "old prompt" }));
  db.prepare("insert into part values (?, ?, ?, 0, 0, ?)").run("p2", "msg2", ID, JSON.stringify({ type: "text", text: "old answer" }));
  db.close();

  assert.match(digestOpencodeText(ID, env), /^operator: old prompt\n.*old answer/s);
});
