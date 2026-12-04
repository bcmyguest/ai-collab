/**
 * Hook events past the read gate (scripts/ai-collab-hook.mjs): delivery, activity, rewake, session records.
 * Loaded only by calls that need it, so a gate-only call skips these modules.
 */
import { loadConfig } from "./config.ts";
import { claimInbox, publishStatus, sendMessage } from "./messaging.ts";
import { childHint, exportParent, greetParent, parentLine } from "./family.ts";
import { blockedHint, deniedNote } from "./blocked.ts";
import { formatInbox, hookOutput, identityLine, stopOutput } from "./format.ts";
import { lessonsNote } from "./lessons.ts";
import { surfaceAlwaysOnNote, surfaceNote } from "./harness-surface.ts";
import { currentMode, operatorPrompt, storedMode, takeModeNote } from "./mode.ts";
import { SYSTEM_PROMPT_ENV } from "./machine-prompt.ts";
import { decideStop, markStopRunning, noteHeld, takeHeld } from "./stop.ts";
import { closeQuestion, openQuestions } from "./questions.ts";
import { REQUIRE_RUN_CODE_ENV } from "./code-mode.ts";
import { recordSession, sessionName, standsDown, readOwned } from "./sessions/registry.ts";
import { padText, readPad } from "./pad.ts";
import { MANAGED_ENV, MANAGED_START_REFUSED, managedStartAllowed } from "./subagent-guard.ts";
import { harnessProcess, isRunning, processStart } from "./process.ts";
import { CLAIM_SETTLE_MS, STOP_GRACE_MS, WAITER_MAX_S, runWaiter, takeWaiterSlot } from "./waiter.ts";
import { ON_DEMAND_LOADS, contextUsage, dropOnDemandFiles, readContext, recordInstructions, reportContext } from "./usage.ts";
import { activityEvents, publishActivity } from "./activity.ts";
import { compactionFields } from "./compaction.ts";
import { clearFields } from "./session-events.ts";
import { sendReceipts, settleReceipts } from "./receipts.ts";
import { closeTerminalCards, decideApproval, decideQuestion } from "./approvals.ts";
import { classifyLimit } from "./limits.ts";
import { alertLimit } from "./limit-alert.ts";
import { hookTrace } from "./cursor-trace.ts";

const EVENTS = new Map([
  ["sessionstart", "SessionStart"],
  ["startup", "SessionStart"],
  ["userpromptsubmit", "UserPromptSubmit"],
  ["beforesubmitprompt", "UserPromptSubmit"],
  ["posttooluse", "PostToolUse"],
  ["stop", "Stop"],
  ["sessionend", "SessionEnd"],
  ["precompact", "PreCompact"],
  ["postcompact", "PostCompact"],
  ["permissionrequest", "PermissionRequest"],
  ["permissiondenied", "PermissionDenied"],
  ["beforeshellexecution", "PermissionRequest"],
  ["beforemcpexecution", "PermissionRequest"],
]);
// Events that refresh the recorded session name; Codex names a thread after its first prompt.
const NAMED_EVENTS = new Set(["SessionStart", "UserPromptSubmit", "Stop"]);
// Events that show the session working: the first one after a published "hold" publishes "start".
const WORK_EVENTS = new Set(["userpromptsubmit", "beforesubmitprompt", "pretooluse", "posttooluse", "posttoolusefailure", "subagentstart", "precompact"]);
// ai-collab tools that wait for the operator inside a hold: calling them keeps the hold status.
const HOLD_TOOLS = new Set(["wait_for_answer", "wait_for_operator"]);
// Stop continuations that put the session back to work after a hold.
const WORK_AFTER_HOLD = new Set(["messages", "answer"]);
// Cursor permission hooks fall through to Cursor's own prompt with "ask".
const CURSOR_PERMISSION = new Set(["beforeshellexecution", "beforemcpexecution"]);
// Harnesses whose ai-collab plugin or extension places the lesson note on the system prompt itself; the note
// reaches them in a lessons field. On the others additionalContext is already the harness's system channel.
const EXTENSION_HOSTS = new Set(["opencode", "pi"]);

// The Harness² start note (lib/lessons.ts) plus the editable surface note (lib/harness-surface.ts).
// A resume continues a conversation that already carries them, so it gets none.
function startNote(cfg, host, msg) {
  if (msg?.source === "resume") return "";
  return [lessonsNote(cfg.stateDir, cfg.project, host, process.env), surfaceNote(cfg.root || "")].filter(Boolean).join("");
}

// UserPromptSubmit overlay: always-on surface so AGENTS.local.md / memory edits land mid-session.
// Extension hosts (opencode, pi) put this on the lessons field, which replaces the session instruction
// entry — so re-include the lesson library note whenever the surface note is non-empty.
function turnSurfaceNote(cfg, host) {
  const surface = surfaceAlwaysOnNote(cfg.root || "");
  if (!surface) return "";
  if (!EXTENSION_HOSTS.has(host)) return surface;
  return [lessonsNote(cfg.stateDir, cfg.project, host, process.env), surface].filter(Boolean).join("");
}

// A compaction start or clear carries the meter's last reading; a compaction start also counts the on-demand files it drops.
function stampContext(cfg, events) {
  const context = readContext(cfg);
  const tokensBefore = context.tokens ?? undefined;
  const filesDropped = context.files.filter(entry => ON_DEMAND_LOADS.has(entry.load)).length;
  return events.map(event => {
    if (event.clear) return { ...event, clear: clearFields({ tokensBefore }) };
    if (event.compaction?.phase === "started") return { ...event, compaction: compactionFields({ ...event.compaction, tokensBefore, filesDropped }) };
    return event;
  });
}

// An ai-collab wait tool, by its MCP name (mcp__ai-collab__wait_for_answer, mcp__plugin_ai-collab_ai-collab__…) or bare name.
function holdTool(name) {
  if (typeof name !== "string") return false;
  const parts = name.split("__");
  return HOLD_TOOLS.has(parts.at(-1)) && (parts.length === 1 || parts.slice(0, -1).some((p) => p.endsWith("ai-collab")));
}

// Output for an activity-only registration: Cursor's beforeSubmitPrompt must allow the prompt explicitly.
function neutral(host, key) {
  if (host === "cursor" && CURSOR_PERMISSION.has(key)) return { permission: "ask" };
  return host === "cursor" && key === "beforesubmitprompt" ? { continue: true } : {};
}

// After compaction, Claude fires SessionStart with source "compact"; its context carries the session's pad (PostCompact output is ignored).
function compactPad(cfg, msg) {
  if (msg?.source !== "compact" || readOwned(cfg, cfg.session)?.padOff === true) return "";
  return padText(readPad(cfg, `${cfg.peer}#${cfg.session}`));
}

async function deliver(cfg, host, event, msg, key) {
  if (event === "PermissionRequest") {
    // The harness may kill a waiting hook, for example when the prompt is answered in the terminal; close the request.
    const ctrl = new AbortController();
    for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(name, () => ctrl.abort());
    return decideApproval(cfg, { host, key, input: msg, signal: ctrl.signal });
  }
  // An auto-mode denial never prompts, so in AFK mode on or quiet the operator hears of it on the channel.
  if (event === "PermissionDenied") {
    const { mode } = await currentMode(cfg).catch(() => storedMode(cfg));
    if (mode !== "off" && cfg.session) await sendMessage(cfg, "all", deniedNote(msg, `${cfg.peer}#${cfg.session}`)).catch(() => {});
    return {};
  }
  // A subagent shares its parent's session id; its messages stay queued for the root session.
  if (typeof msg.agent_id === "string" && msg.agent_id) return neutral(host, key);
  if (["PostToolUse", "Stop", "PreCompact"].includes(event)) {
    const usage = contextUsage(host, msg);
    await reportContext(cfg, usage.tokens, { window: usage.window }).catch(() => {});
  }
  if (event === "PreCompact") return {};
  if (event === "Stop") {
    const onHold = async () => {
      await publishStatus(cfg, { event: "hold", harness: host });
      noteHeld(cfg);
    };
    const decision = await decideStop(cfg, { host, input: msg, onHold, marked: stopMarked });
    // A message or an answer ends the hold: the session works again.
    if (decision.action === "continue" && WORK_AFTER_HOLD.has(decision.why) && takeHeld(cfg)) {
      await publishStatus(cfg, { event: "start", harness: host }).catch(() => {});
    }
    if (decision.action === "continue") {
      const note = await takeModeNote(cfg);
      return stopOutput(host, [note, decision.text].filter(Boolean).join("\n"));
    }
  }
  if (event === "Stop" || event === "SessionEnd") {
    takeHeld(cfg);
    await publishStatus(cfg, { event: "stop", harness: host }).catch(() => {});
    return {};
  }
  let family = "";
  if (event === "SessionStart") {
    await publishStatus(cfg, { event: "start", harness: host }).catch(() => {});
    await currentMode(cfg).catch(() => {});
    if (host === "claude") exportParent(cfg, process.env.CLAUDE_ENV_FILE);
    await greetParent(cfg, { harness: host, cwd: msg.cwd }).catch(() => {});
    family = [compactPad(cfg, msg), parentLine(cfg), childHint(cfg), blockedHint(cfg, host)].filter(Boolean).join("\n");
  }
  const messages = await claimInbox(cfg, { throttle: event !== "SessionStart", limit: 4 });
  sendReceipts(cfg, messages.map((m) => m.id));
  const note = await takeModeNote(cfg, { force: event === "SessionStart" });
  const identity = event === "SessionStart" ? identityLine(cfg) : "";
  const lessons = event === "SessionStart" ? startNote(cfg, host, msg) : (event === "UserPromptSubmit" ? turnSurfaceNote(cfg, host) : "");
  const text = [note, identity, family, EXTENSION_HOSTS.has(host) ? "" : lessons, formatInbox(messages, { session: cfg.session, peer: cfg.peer })].filter(Boolean).join("\n");
  const out = hookOutput(host, event, text);
  return EXTENSION_HOSTS.has(host) && lessons ? { ...out, lessons } : out;
}

// Claude asyncRewake registration: waits for a peer message and exits 2 with it, which wakes an idle session.
async function rewake(cfg, host, msg, env) {
  if (host !== "claude" || !cfg.session || (typeof msg.agent_id === "string" && msg.agent_id)) return;
  // Grok runs Claude plugin hooks but ignores asyncRewake, so the waiter would hold its prompt or stop in the foreground.
  if (env.GROK_HOOK_EVENT) return;
  const harness = harnessProcess(host);
  // A headless run is never idle, and an exit 2 at UserPromptSubmit blocks its prompt; its own hooks deliver messages.
  if (harness?.headless) return;
  const release = await takeWaiterSlot(cfg);
  const ctrl = new AbortController();
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(name, () => ctrl.abort());
  let result = { code: 0 };
  try {
    result = await runWaiter(cfg, {
      maxMs: (Number(process.env.AI_COLLAB_WAITER_MAX_S) || WAITER_MAX_S) * 1000, signal: ctrl.signal,
      graceMs: String(msg.hook_event_name || "").toLowerCase() === "stop" ? STOP_GRACE_MS : 0,
      settleMs: CLAIM_SETTLE_MS,
      alive: () => !harness || isRunning(harness),
    });
  } finally {
    release();
  }
  if (result.code !== 2) process.exit(0);
  process.stderr.write(`${result.text}\n`, () => process.exit(2));
}

let tracedExport = null;
// Set once main() has written this Stop hook's marker; deliver() then leaves the marker to the exit handler.
let stopMarked = false;

/** The Cursor trace export started by run(), awaited after the output so it never delays it. */
export const traced = () => tracedExport;

/** Handles one hook call that passed the gate; emit writes its one JSON output. */
export async function run({ argv, host, activityOnly, msg, cwd, env, sessionId, session, key, emit }) {
  // Backstop for a shell start the command check misses (bash -c, npx): a managed env without a ticket stops the harness.
  if ((key === "sessionstart" || key === "startup") && !argv.includes("--rewake")
      && !managedStartAllowed(env, harnessProcess(host) ?? { pid: process.ppid, start: processStart(process.ppid) })) {
    return emit({ continue: false, stopReason: MANAGED_START_REFUSED });
  }
  // Every Cursor run, joined project or not, records its turn for the OTLP trace (lib/cursor-trace.ts); never awaited before output.
  tracedExport = host === "cursor" ? hookTrace(msg, { env }).catch(() => null) : null;
  const cfg = loadConfig(env, { cwd, host, session });
  if (!cfg.enabled) return emit(neutral(host, key));
  // The runner drives an owned session and publishes everything itself (docs/owned-sessions-contract.md).
  // An owned session's runner cannot inject system context itself, so this hook still carries the lesson note and the compaction pad.
  if (standsDown(cfg, { label: session })) {
    if (key !== "sessionstart") return emit(neutral(host, key));
    const lessons = startNote(cfg, host, msg);
    const text = [compactPad(cfg, msg), EXTENSION_HOSTS.has(host) ? "" : lessons].filter(Boolean).join("\n");
    const out = text ? hookOutput(host, "SessionStart", text) : neutral(host, key);
    return emit(EXTENSION_HOSTS.has(host) && lessons ? { ...out, lessons } : out);
  }
  if (argv.includes("--rewake")) return rewake(cfg, host, msg, env);
  // Marked before the session record and context report, so the rewake waiter yields from this hook's first moment.
  if (key === "stop" && !activityOnly && !(typeof msg.agent_id === "string" && msg.agent_id)) {
    process.once("exit", markStopRunning(cfg));
    stopMarked = true;
  }

  // Started first and awaited last, so delivery never waits on it.
  const events = key === "precompact" || key === "sessionend" ? stampContext(cfg, activityEvents(host, key, msg)) : activityEvents(host, key, msg);
  if (env[SYSTEM_PROMPT_ENV] === "1") {
    for (const event of events) if (event.type === "prompt") event.system = true;
  }
  const activity = publishActivity(cfg, host, events).catch(() => 0);
  // A finished compaction has dropped the on-demand files, so the next one must not count them again.
  const dropped = key === "postcompact" ? dropOnDemandFiles(cfg).catch(() => false) : Promise.resolve(false);
  // A view-only approval card (AFK off) closes once a later event shows the terminal prompt resolved.
  const closing = closeTerminalCards(cfg, { host, key, input: msg }).catch(() => []);
  // Claude's StopFailure with error rate_limit: a limit card for this session, one per window (lib/limit-alert.ts).
  const limit = key === "stopfailure" && host === "claude" && !(typeof msg.agent_id === "string" && msg.agent_id) ? classifyLimit("claude", { kind: "stop_failure", ...msg }) : null;
  const limited = limit ? alertLimit(cfg, { harness: "claude", limit, auto: true }).catch(() => ({})) : Promise.resolve({});
  const event = EVENTS.get(key);
  let output = neutral(host, key);
  // A prompt the operator typed (not a wake run, agent hand-back or ai-collab's own text); recorded, AFK unchanged.
  const typed = (key === "userpromptsubmit" || key === "beforesubmitprompt") && operatorPrompt(msg.prompt);
  // A subagent's hooks carry the parent's session id; its cwd (often a worktree) must not rename the parent.
  const subagent = typeof msg.agent_id === "string" && msg.agent_id !== "";
  // The operator answered at the terminal, so the session's open phone questions no longer hold its Stop.
  if (typed && !subagent) for (const q of openQuestions(cfg)) await closeQuestion(cfg, q.id).catch(() => {});
  // The PreToolUse matcher for AskUserQuestion blocks until the phone answers or the terminal dialog takes over.
  if (key === "pretooluse" && msg.tool_name === "AskUserQuestion" && !activityOnly) {
    const ctrl = new AbortController();
    for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(name, () => ctrl.abort());
    return emit(subagent ? {} : await decideQuestion(cfg, { host, input: msg, signal: ctrl.signal }));
  }
  // A turn start or a tool call after a hold: the session works again, so the hold status ends.
  const resumed = !subagent && WORK_EVENTS.has(key) && !holdTool(msg.tool_name) && takeHeld(cfg) ?publishStatus(cfg, { event: "start", harness: host }).catch(() => {}) : Promise.resolve();
  // Claude's InstructionsLoaded: an instruction file entered the context; recorded for the session's context view.
  if (key === "instructionsloaded" && !subagent) await recordInstructions(cfg, msg).catch(() => {});
  if (event || events.length) {
    try {
      if (!subagent) await recordSession(cfg, {
        id: sessionId, cwd, harness: host, event: event || key.slice(0, 32), proc: harnessProcess(host), parent: cfg.parent,
        name: NAMED_EVENTS.has(event) ? sessionName(host, msg, env) : "", model: msg.model,
        requireRunCode: env[REQUIRE_RUN_CODE_ENV] === "1", managed: env[MANAGED_ENV] === "1",
        ...(typed ? { operatorPromptAt: Date.now() } : {}),
      }).catch(() => {});
      if (event && !activityOnly) output = await deliver(cfg, host, event, msg, key);
    } catch {
      output = neutral(host, key);
    }
  }
  emit(output);
  await Promise.all([activity, closing, dropped, limited, resumed, settleReceipts()]);
}
