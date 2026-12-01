// The pi extension (lib/pi-extension.mjs): hooks only; its MCP server entry starts the ai-collab server, whose send_to_all reaches the bus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createPiExtension, hostMcpServer, APPROVAL_TITLE } from "../lib/pi-extension.mjs";
import { PI_MCP_SERVER } from "../lib/pi.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";

const SESSION_ID = "019ad0a1-0000-7000-8000-00000000c0de";
const LABEL = "aabbccddeeff0123";

// The slice of pi's ExtensionAPI the extension uses, recording what it registers and sends.
function fakePi() {
  const tools = new Map();
  const servers = new Map();
  const handlers = new Map();
  const sent = [];
  return {
    tools, servers, handlers, sent,
    registerTool: (tool) => { tools.set(tool.name, tool); },
    registerMcpServer: (name, config) => { servers.set(name, config); },
    on: (event, handler) => handlers.set(event, handler),
    sendMessage: (message, options) => sent.push({ message, options }),
    sendUserMessage: (text, options) => sent.push({ text, options }),
  };
}

const ctx = (confirm = async () => true) => ({ cwd: process.cwd(), hasUI: true, ui: { confirm }, sessionManager: { getSessionId: () => SESSION_ID }, getContextUsage: () => ({ tokens: 10 }) });

test("the pi extension registers no tools, only the ai-collab MCP server, declared directly", async () => {
  const pi = fakePi();
  await createPiExtension({ run: async () => ({}), env: {} })(pi);
  assert.equal(pi.tools.size, 0);
  assert.deepEqual([...pi.servers.keys()], [PI_MCP_SERVER]);
  const server = pi.servers.get(PI_MCP_SERVER);
  assert.equal(server.command, process.execPath);
  assert.match(server.args[0], /scripts\/ai-collab-mcp\.mjs$/);
  assert.equal(server.args[1], "pi");
  assert.equal(server.exposure, "direct", "no tool_search or codemode step before send_to_all");
  assert.deepEqual(server.env, { AI_COLLAB_PEER: "pi" });
});

test("the host MCP entry starts the ai-collab server, and its send_to_all reaches the bus", { timeout: 20000 }, async (t) => {
  const fake = await startFakeNtfy();
  const server = hostMcpServer();
  const child = spawn(server.command, server.args, { env: { ...peerEnv(fake, { peer: "pi" }), ...server.env }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { child.kill(); return fake.close(); });
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const request = async (method, params) => {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const response = JSON.parse((await output.next()).value);
    assert.ok(response.result, JSON.stringify(response));
    return response.result;
  };
  await request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "pi", version: "1.7.0" } });
  const { tools } = await request("tools/list", {});
  assert.ok(tools.some((tool) => tool.name === "send_to_all"));
  const result = await request("tools/call", { name: "send_to_all", arguments: { body: "hello from pi", session: LABEL } });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const posted = fake.state.publishes.at(-1);
  assert.equal(posted.topic, "ai-collab-demo--to--all");
  assert.ok(JSON.stringify(posted).includes("hello from pi"));
});

test("before_agent_start adds the instructions and pending context; tool_call asks before bash only when approvals are on", async () => {
  const runs = [];
  const run = async (input) => { runs.push(input); return input.hook_event_name === "SessionStart" ? { hookSpecificOutput: { additionalContext: "pad text" } } : {}; };
  const pi = fakePi();
  await createPiExtension({ run, env: { AI_COLLAB_PI_APPROVALS: "1" } })(pi);
  await pi.handlers.get("session_start")({ reason: "startup" }, ctx());
  const started = await pi.handlers.get("before_agent_start")({ messageType: "user", prompt: "hi", systemPrompt: "base" }, ctx());
  assert.match(started.systemPrompt, /^base\n\nAI Collab connects/);
  assert.equal(started.message.content, "pad text");
  assert.equal(started.message.display, false);

  const asked = [];
  const deny = async (title, message) => { asked.push({ title, message: JSON.parse(message) }); return false; };
  assert.equal(await pi.handlers.get("tool_call")({ toolName: "read", input: { path: "a" }, toolCallId: "1" }, ctx(deny)), undefined);
  const blocked = await pi.handlers.get("tool_call")({ toolName: "bash", input: { command: "ls" }, toolCallId: "2" }, ctx(deny));
  assert.equal(blocked.block, true);
  assert.deepEqual(asked, [{ title: APPROVAL_TITLE, message: { tool: "bash", input: { command: "ls" } } }]);
  await pi.handlers.get("session_compact")({}, ctx());
  assert.deepEqual(pi.sent.at(-1).options, { deliverAs: "nextTurn" });
  assert.equal(runs.at(-1).source, "compact");
});

test("session_start lessons ride the system prompt on every turn, not the hidden message", async () => {
  const pi = fakePi();
  const run = async (input) => (input.hook_event_name === "SessionStart" ? { lessons: "\n\n<ai-collab-lessons>\n- When x: do y\n</ai-collab-lessons>" } : {});
  await createPiExtension({ run, env: {} })(pi);
  await pi.handlers.get("session_start")({ reason: "startup" }, ctx());
  const first = await pi.handlers.get("before_agent_start")({ messageType: "user", prompt: "hi", systemPrompt: "base" }, ctx());
  assert.match(first.systemPrompt, /<ai-collab-lessons>\n- When x: do y\n<\/ai-collab-lessons>$/);
  const second = await pi.handlers.get("before_agent_start")({ messageType: "user", prompt: "again", systemPrompt: "base" }, ctx());
  assert.match(second.systemPrompt, /<ai-collab-lessons>/, "the note stays on the system prompt each turn");
});

test("a custom-message turn runs no UserPromptSubmit, and an agent_end pi will retry runs no Stop", async () => {
  const runs = [];
  const pi = fakePi();
  await createPiExtension({ run: async (input) => { runs.push(input.hook_event_name); return { decision: "block", reason: "next" }; }, env: {} })(pi);
  const started = await pi.handlers.get("before_agent_start")({ messageType: "custom", systemPrompt: "base" }, ctx());
  assert.match(started.systemPrompt, /^base\n\nAI Collab connects/);
  assert.deepEqual(runs, []);
  await pi.handlers.get("agent_end")({ messages: [], willRetry: true }, ctx());
  assert.deepEqual(runs, []);
  await pi.handlers.get("agent_end")({ messages: [] }, ctx());
  assert.deepEqual(runs, ["Stop"]);
  assert.deepEqual(pi.sent.at(-1), { text: "next", options: { deliverAs: "followUp" } });
});
