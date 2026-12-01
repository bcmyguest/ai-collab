// Reflector digests on the transcript shapes the harnesses write today (lib/reflect.ts, docs/harness-improvement.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { digestClaudeText, digestCodexText } from "../lib/reflect.ts";

const jsonl = lines => lines.map(line => JSON.stringify(line)).join("\n");

test("the Claude digest keeps a typed prompt and leaves out request blobs, injected reminders, meta and summary entries", () => {
  const digest = digestClaudeText(jsonl([
    { type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "Base directory for this skill: /skills/x" }] } },
    { type: "user", message: { role: "user", content: "fix the login redirect" } },
    { type: "api-request-blob", message: { role: "user", content: "fix the login redirect" } },
    { type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation" } },
    { type: "user", message: { role: "user", content: [{ type: "text", text: "<system-reminder>\nContents of CLAUDE.md ...\n</system-reminder>" }] } },
    { type: "user", message: { role: "user", content: [{ type: "text", text: "<system-reminder>hook</system-reminder>use the staging URL" }] } },
    { type: "user", message: { role: "user", content: [{ type: "text", text: "<task-notification><task-id>b1</task-id></task-notification>" }] } },
    { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "redirect fixed" }] } },
  ]));
  assert.equal(digest, "operator: fix the login redirect\noperator: use the staging URL\nassistant: redirect fixed");
});

test("the Codex digest reads item_completed rollouts: prompts, replies, commands and failed commands", () => {
  const item = item => ({ type: "event_msg", payload: { type: "item_completed", item } });
  const digest = digestCodexText(jsonl([
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions" }] } },
    item({ type: "UserMessage", content: [{ type: "text", text: "graph the rolling accuracy" }] }),
    { type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: "tools.exec_command(...)" } },
    item({ type: "CommandExecution", command: ["/bin/bash", "-lc", "uv run pytest"], status: "failed", exit_code: "2", aggregated_output: "error: Could not acquire lock" }),
    item({ type: "CommandExecution", command: ["/bin/bash", "-lc", "ls output"], status: "completed", exit_code: 0, aggregated_output: "x" }),
    item({ type: "AgentMessage", content: [{ type: "Text", text: "chart added" }] }),
  ]));
  assert.equal(digest, [
    "operator: graph the rolling accuracy",
    "tool error: uv run pytest -> exit 2: error: Could not acquire lock",
    "tool: shell ls output",
    "assistant: chart added",
  ].join("\n"));
});

test("the closing line fits inside the digest cap", () => {
  const lines = Array.from({ length: 50 }, (_, i) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: `step ${i} ` + "x".repeat(150) }] } }));
  lines.unshift({ type: "user", message: { role: "user", content: "start" } });
  lines.push({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "final " + "y".repeat(900) }] } });
  const digest = digestClaudeText(jsonl(lines), 2_000);
  assert.ok(digest.length <= 2_000, `digest is ${digest.length} chars`);
  assert.match(digest, /^operator: start/);
  assert.match(digest, /final y+/);
});
