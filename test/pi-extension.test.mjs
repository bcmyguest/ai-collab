// The pi extension (lib/pi-extension.mjs): the tools it registers match the MCP surface, and a call reaches the bus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionLabel } from "../lib/config.ts";
import { createPiExtension, APPROVAL_TITLE } from "../lib/pi-extension.mjs";
import { toolClient } from "../lib/tool-api.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";

const SESSION_ID = "019ad0a1-0000-7000-8000-00000000c0de";

// The slice of pi's ExtensionAPI the extension uses, recording what it registers and sends.
function fakePi() {
  const tools = new Map();
  const handlers = new Map();
  const sent = [];
  let active = [];
  return {
    tools, handlers, sent,
    registerTool: (tool) => { tools.set(tool.name, tool); if (!active.includes(tool.name)) active.push(tool.name); },
    getActiveTools: () => [...active],
    setActiveTools: (names) => { active = [...names]; },
    on: (event, handler) => handlers.set(event, handler),
    sendMessage: (message, options) => sent.push({ message, options }),
    sendUserMessage: (text, options) => sent.push({ text, options }),
  };
}

const ctx = (confirm = async () => true) => ({ cwd: process.cwd(), hasUI: true, ui: { confirm }, sessionManager: { getSessionId: () => SESSION_ID }, getContextUsage: () => ({ tokens: 10 }) });

test("the pi extension registers the MCP tool list and a send_to_all call reaches the bus", { timeout: 20000 }, async (t) => {
  const fake = await startFakeNtfy();
  const env = peerEnv(fake, { peer: "pi" });
  Object.assign(process.env, env);
  const hooks = [];
  const pi = fakePi();
  await createPiExtension({ run: async (input) => { hooks.push(input.hook_event_name); return {}; }, env })(pi);
  t.after(async () => { await pi.handlers.get("session_shutdown")?.({ reason: "quit" }, ctx()); await fake.close(); });

  const mcpNames = toolClient({ env, host: "pi" }).listTools().map(({ name }) => name);
  assert.deepEqual([...pi.tools.keys()], mcpNames);
  assert.ok(mcpNames.includes("send_to_all"));
  assert.equal(pi.tools.get("send_to_all").parameters.required.includes("session"), false, "pi fills the session label in");

  await pi.handlers.get("session_start")({ reason: "startup" }, ctx());
  const result = await pi.tools.get("send_to_all").execute("call_1", { body: "hello from pi" }, undefined, undefined, ctx());
  assert.equal(result.content[0].type, "text");
  const posted = fake.state.publishes.at(-1);
  assert.equal(posted.topic, "ai-collab-demo--to--all");
  assert.ok(JSON.stringify(posted).includes("hello from pi"));
  assert.ok(JSON.stringify(posted).includes(sessionLabel(SESSION_ID)), "the session label is filled in");
  assert.deepEqual(hooks, ["SessionStart"]);
});

test("before_agent_start adds the instructions and pending context; tool_call asks before bash only when approvals are on", async () => {
  const runs = [];
  const run = async (input) => { runs.push(input); return input.hook_event_name === "SessionStart" ? { hookSpecificOutput: { additionalContext: "pad text" } } : {}; };
  const workers = () => ({ listTools: async () => [], callTool: async () => ({ text: "", isError: false }), stop: async () => {} });
  const pi = fakePi();
  await createPiExtension({ run, workers, env: { AI_COLLAB_PI_APPROVALS: "1" } })(pi);
  await pi.handlers.get("session_start")({ reason: "startup" }, ctx());
  const started = await pi.handlers.get("before_agent_start")({ prompt: "hi", systemPrompt: "base" }, ctx());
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
