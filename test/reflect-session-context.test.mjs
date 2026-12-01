import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tempDir } from "./helpers/tmp.mjs";
import { digestOpencodeText } from "../lib/reflect.ts";

const ID = "ses_dd0d74bfaffeoAvbA0JSjydh7G";

// The OpenCode plugin appends the session-start context to the first prompt as plain [ai-collab] lines. They are
// the harness's words, not the operator's: read as operator lines they crowd the digest and look like corrections.
test("an OpenCode prompt digests without the ai-collab session-start lines; relayed operator words stay", (t) => {
  const data = tempDir(t, "reflect-context-");
  mkdirSync(join(data, "opencode"), { recursive: true });
  const db = new DatabaseSync(join(data, "opencode", "opencode.db"));
  db.exec("create table message (id text, session_id text, time_created integer, time_updated integer, data text); create table session_message (id text, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);");
  const prompt = [
    "Fix the reply tool",
    "",
    "[ai-collab] Operator AFK mode is ON: the operator is away from the terminal. At each milestone, post a note.",
    "[ai-collab] Your sender identity is opencode#b9d04f5c06b6e85e. Answer an operator direct message with reply_to_operator.",
    "[ai-collab] To hand work to another agent, call the ai-collab spawn_agent tool (harness, model, brief).",
    "[ai-collab] Native subagents run Claude only; use spawn_agent for another harness.",
    "[ai-collab] You were started by the agent claude#da6529755ca10167; your address is opencode#b9d04f5c06b6e85e.",
    "[ai-collab] When auto mode or a hook blocks an action you need, ask the operator.",
  ].join("\n");
  const add = db.prepare("insert into session_message values (?, ?, ?, ?, 0, 0, ?)");
  add.run("m0", ID, "user", 0, JSON.stringify({ text: prompt }));
  add.run("m1", ID, "synthetic", 1, JSON.stringify({ text: "[ai-collab] The operator answered your question id=4a45: answer=\"Tool missing for a harness\"" }));
  add.run("m2", ID, "assistant", 2, JSON.stringify({ content: [{ type: "text", text: "Done." }] }));
  db.close();

  const lines = digestOpencodeText(ID, { XDG_DATA_HOME: data }).split("\n");
  assert.equal(lines[0], "operator: Fix the reply tool");
  assert.match(lines[1], /^operator: \[ai-collab\] The operator answered your question id=4a45/);
  assert.equal(lines.length, 3, lines.join("\n"));
});
