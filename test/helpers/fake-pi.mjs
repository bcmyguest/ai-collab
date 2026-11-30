#!/usr/bin/env node
// A fake `pi --mode rpc`: answers the rpc commands the pi adapter sends and scripts a turn by prompt text.
// FAKE_PI_LOG names a file that gets {argv} and then each command frame, one JSON line each.
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const APPROVAL_TITLE = "ai-collab:tool_approval";
const log = (value) => { if (process.env.FAKE_PI_LOG) appendFileSync(process.env.FAKE_PI_LOG, JSON.stringify(value) + "\n"); };
const out = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
const argv = process.argv.slice(2);
// The adapter checks the version first; FAKE_PI_VERSION stands in for an older pi.
if (argv.includes("--version")) { process.stdout.write(`${process.env.FAKE_PI_VERSION || "1.7.0"}\n`); process.exit(0); }
// node --test runs every file under test/; without the rpc flag this is not the adapter starting it.
if (!argv.includes("--mode")) process.exit(0);
const flag = (name) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
const resumed = flag("--session");
const sessionId = resumed ? resumed.replace(/^.*_/, "").replace(/\.jsonl$/, "") : randomUUID();
const sessionFile = resumed?.endsWith(".jsonl") ? resumed : `/tmp/fake-pi/2026_${sessionId}.jsonl`;
const dialogs = new Map();
let running = null;

log({ argv, owned: process.env.AI_COLLAB_OWNED, approvals: process.env.AI_COLLAB_PI_APPROVALS });

const assistant = (text, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason });
function end(text, stopReason) {
  running = null;
  out({ type: "agent_end", messages: [{ role: "user", content: "hi" }, assistant(text, stopReason)] });
}
function say(text) {
  out({ type: "message_start", message: { role: "assistant", content: [] } });
  out({ type: "message_update", message: {}, assistantMessageEvent: { type: "text_delta", delta: text } });
  out({ type: "message_end", message: assistant(text) });
}
function tool(id, name, args, result, isError = false) {
  out({ type: "tool_execution_start", toolCallId: id, toolName: name, args });
  out({ type: "tool_execution_end", toolCallId: id, toolName: name, result: { content: [{ type: "text", text: result }] }, isError });
}
function confirm(tool, input) {
  const id = randomUUID();
  out({ type: "extension_ui_request", id, method: "confirm", title: APPROVAL_TITLE, message: JSON.stringify({ tool, input }) });
  return new Promise((resolve) => dialogs.set(id, resolve));
}

async function prompt(message) {
  running = message;
  out({ type: "agent_start" });
  if (message.includes("hang")) return say("working");
  if (message.includes("approve")) {
    const answer = await confirm("bash", { command: "ls" });
    tool("call_2", "bash", { command: "ls" }, answer.confirmed ? "a.txt" : "The operator denied this tool call.", !answer.confirmed);
    return end(answer.confirmed ? "ran" : "denied");
  }
  if (message.includes("fail")) return end("", "error");
  // pi 1.7: an agent_end that pi follows with a retry of the same run.
  if (message.includes("retry")) { out({ type: "agent_end", messages: [assistant("", "error")], willRetry: true }); say("retried"); return end("retried"); }
  say("hello ");
  tool("call_1", "send_to_all", { message: "hi" }, "sent");
  say("done");
  end("done");
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));

function handle(frame) {
  log(frame);
  const ok = (data) => out({ id: frame.id, type: "response", command: frame.type, success: true, ...(data === undefined ? {} : { data }) });
  switch (frame.type) {
    case "get_state": return ok({ sessionId, sessionFile, isStreaming: Boolean(running) });
    case "prompt":
      if (running) return out({ id: frame.id, type: "response", command: "prompt", success: false, error: "busy" });
      // A command pi handles itself starts no run (pi 1.7 disposition "handled").
      if (frame.message.startsWith("/")) return ok({ disposition: "handled" });
      ok({ disposition: "started" });
      return void prompt(frame.message);
    case "steer":
      ok();
      if (running?.includes("hang")) { say(`steered: ${frame.message}`); end("steered"); }
      return;
    case "abort":
      if (running) end("", "aborted");
      return ok();
    case "compact": return ok({ summary: "s", firstKeptEntryId: "e1", tokensBefore: 1234 });
    case "get_session_stats": return ok({ contextUsage: { tokens: 600, contextWindow: 2000, percent: 30 } });
    case "set_model": return ok({ provider: frame.provider, id: frame.modelId });
    case "extension_ui_response": {
      const resolve = dialogs.get(frame.id);
      dialogs.delete(frame.id);
      return resolve?.(frame);
    }
    default: return out({ id: frame.id, type: "response", command: frame.type, success: false, error: "unknown command" });
  }
}
