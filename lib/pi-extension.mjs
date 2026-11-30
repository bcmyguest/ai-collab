// pi extension: serves the ai-collab tools (pi has no MCP) and maps pi events to scripts/ai-collab-hook.mjs --host pi.
// The runner loads it with `pi --mode rpc -e <this file>` (runner/adapters/pi.ts); docs/pi.md maps each hook to its pi event.
import { sessionLabel } from "./config.ts";
import { ACTIVITY_TIMEOUT_MS, HOOK_TIMEOUT_MS, contextText, runHook } from "./opencode-plugin.mjs";
import { INSTRUCTIONS } from "./surfaces/instructions.ts";
import { toolWorkers } from "./surfaces/mcp-reload.ts";
import { registerPiTools } from "./surfaces/render-pi.ts";

export const HOST = "pi";
export const CUSTOM_TYPE = "ai-collab";
// Set by the runner adapter: the extension asks before APPROVAL_TOOLS and the adapter answers by the session's mode.
export const APPROVALS_ENV = "AI_COLLAB_PI_APPROVALS";
export const APPROVAL_TOOLS = ["bash", "edit", "write"];
// The confirm dialog title the adapter recognises as a tool approval; its message is JSON {tool, input}.
export const APPROVAL_TITLE = "ai-collab:tool_approval";
const TOOL_SCRIPT = new URL("../scripts/ai-collab-mcp-tools.mjs", import.meta.url);
// A deploy replaces package.json; the worker then restarts and the tools are listed again.
const WATCH = new URL("../package.json", import.meta.url);

const textOf = (content) => (Array.isArray(content) ? content.filter((p) => p?.type === "text").map((p) => p.text).join("\n") : typeof content === "string" ? content : "");

/** The extension factory; run, workers and env are injectable for tests. */
export function createPiExtension({ run = runHook, workers = toolWorkers, env = process.env } = {}) {
  return async function aiCollab(pi) {
    let sessionId = "";
    let pending = "";
    const tokens = (ctx) => { const n = ctx?.getContextUsage?.()?.tokens; return Number.isSafeInteger(n) ? { context_tokens: n } : {}; };
    const input = (ctx, event, extra = {}) => ({ hook_event_name: event, session_id: sessionId, cwd: ctx?.cwd || process.cwd(), ...extra });
    const call = (ctx, event, extra, options = {}) => Promise.resolve(run(input(ctx, event, extra), { host: HOST, env, timeoutMs: HOOK_TIMEOUT_MS[event] ?? ACTIVITY_TIMEOUT_MS, ...options })).catch(() => ({}));
    const activity = (ctx, event, extra) => { void Promise.resolve(run(input(ctx, event, extra), { host: HOST, env, activity: true })).catch(() => {}); };
    const remember = (ctx) => { sessionId = ctx?.sessionManager?.getSessionId?.() || sessionId; };

    let tools = null;
    const pool = workers({ script: TOOL_SCRIPT, args: [HOST], watch: WATCH, onToolsChanged: () => { void tools?.refresh().catch(() => {}); } });
    tools = registerPiTools(pi, pool, { session: () => sessionLabel(sessionId) });
    try {
      await tools.refresh();
    } catch (error) {
      process.stderr.write(`ai-collab: no tools: ${error.message}\n`);
    }

    // SessionStart: its context waits for the first prompt, since session_start cannot add a message.
    pi.on("session_start", async (event, ctx) => {
      remember(ctx);
      const out = await call(ctx, "SessionStart", { source: event?.reason === "startup" ? "startup" : "resume" });
      pending = [pending, contextText(out)].filter(Boolean).join("\n");
    });

    // UserPromptSubmit, plus the server instructions on the system prompt and any SessionStart or compaction context.
    pi.on("before_agent_start", async (event, ctx) => {
      remember(ctx);
      const out = await call(ctx, "UserPromptSubmit", { prompt: String(event?.prompt ?? "") });
      const text = [pending, contextText(out)].filter(Boolean).join("\n");
      pending = "";
      return {
        systemPrompt: `${event?.systemPrompt ?? ""}\n\n${INSTRUCTIONS}`,
        ...(text ? { message: { customType: CUSTOM_TYPE, content: text, display: false } } : {}),
      };
    });

    // PreToolUse: the read gate first, then the runner's approval through pi's confirm dialog.
    pi.on("tool_call", async (event, ctx) => {
      const extra = { tool_name: event.toolName, tool_input: event.input, tool_use_id: event.toolCallId };
      activity(ctx, "PreToolUse", extra);
      const gate = await call(ctx, "PreToolUse", extra, { gate: true, timeoutMs: ACTIVITY_TIMEOUT_MS });
      const decision = gate?.hookSpecificOutput;
      if (decision?.permissionDecision === "deny") return { block: true, reason: String(decision.permissionDecisionReason || "direct read refused") };
      if (env[APPROVALS_ENV] !== "1" || !APPROVAL_TOOLS.includes(event.toolName) || !ctx?.hasUI) return undefined;
      const ok = await ctx.ui.confirm(APPROVAL_TITLE, JSON.stringify({ tool: event.toolName, input: event.input }));
      return ok ? undefined : { block: true, reason: "The operator denied this tool call." };
    });

    // PostToolUse: delivered messages ride on the tool result.
    pi.on("tool_result", async (event, ctx) => {
      const extra = { tool_name: event.toolName, tool_input: event.input, tool_use_id: event.toolCallId, ...tokens(ctx) };
      if (event.isError) return void activity(ctx, "PostToolUseFailure", { ...extra, error: textOf(event.content) });
      const text = contextText(await call(ctx, "PostToolUse", { ...extra, tool_response: textOf(event.content) }));
      return text ? { content: [...(Array.isArray(event.content) ? event.content : []), { type: "text", text }] } : undefined;
    });

    // Stop: a continuation (waiting messages, an AFK answer) starts the next turn as a follow-up.
    pi.on("agent_end", async (event, ctx) => {
      const last = [...(event?.messages ?? [])].reverse().find((m) => m?.role === "assistant");
      const out = await call(ctx, "Stop", { stop_hook_active: false, last_assistant_message: textOf(last?.content), ...tokens(ctx) });
      if (out?.decision === "block" && typeof out.reason === "string" && out.reason) pi.sendUserMessage(out.reason, { deliverAs: "followUp" });
    });

    pi.on("session_before_compact", async (_event, ctx) => { activity(ctx, "PreCompact", { trigger: "auto", ...tokens(ctx) }); });

    // After a compaction, Claude's SessionStart source "compact" gives the session pad; it joins the next turn.
    pi.on("session_compact", async (_event, ctx) => {
      remember(ctx);
      const text = contextText(await call(ctx, "SessionStart", { source: "compact" }));
      if (text) pi.sendMessage({ customType: CUSTOM_TYPE, content: text, display: false }, { deliverAs: "nextTurn" });
    });

    pi.on("session_shutdown", async (event, ctx) => {
      if (event?.reason === "quit") await call(ctx, "SessionEnd", { reason: "quit" });
      await pool.stop();
    });
  };
}

export default createPiExtension();
