#!/usr/bin/env node
/**
 * Agent hook. Reads one JSON object on stdin and writes exactly one JSON object on stdout.
 * Events: SessionStart (status start + current AFK mode + inbox + the harness's learned lessons), UserPromptSubmit / PostToolUse (inbox, throttled),
 * Stop (deliver waiting messages, AFK wait, important-question hold; see lib/stop.ts), SessionEnd (status stop).
 * Every event also publishes activity (prompts, tool calls and results, assistant text; never thinking) to the
 * project's activity topic unless AI_COLLAB_ACTIVITY=off; that publish runs alongside delivery under a 1.5 s cap.
 * --rewake marks the Claude asyncRewake registration (lib/waiter.ts): it prints no JSON; it exits 2 with the messages on stderr.
 * --activity marks a registration that only publishes activity and returns the neutral output; SessionStart after a compaction adds the session's pad.
 * A Stop hold publishes status "hold"; the hold's message or answer, or the session's next prompt or tool call, publishes "start".
 * InstructionsLoaded (Claude) records the instruction file it loaded in the session's context state (lib/usage.ts).
 * A prompt the operator typed records operatorPromptAt for this session; AFK mode changes only when the operator sets it.
 * --host opencode takes Claude-shaped input from the OpenCode plugin (lib/opencode-plugin.mjs) and answers in Claude's shapes.
 * The lesson note joins SessionStart's additionalContext on claude, codex and cursor, where that is the harness's system
 * channel; opencode and pi get it in a top-level lessons field for their plugin or extension to place on the system prompt.
 * PermissionDenied (Claude auto mode) posts the blocked call to the channel in AFK mode on or quiet (lib/blocked.ts).
 * PermissionRequest (Claude, Codex, OpenCode) and Cursor beforeShellExecution / beforeMCPExecution ask the operator's phone in AFK
 * mode on or quiet (lib/approvals.ts); no answer means no decision, so the harness shows its own prompt.
 * In mode off a Claude or Codex prompt becomes a view-only card; PostToolUse(Failure), Stop, StopFailure, UserPromptSubmit
 * or SessionEnd of that session closes it.
 * Any failure prints {} and exits 0: the session continues unchanged. Transcripts are never read.
 * --read-gate refuses an agent read of the task store or state dir when readsThroughRunCode is on, with the
 * run_code recipe, and otherwise prints {}. Cursor beforeShellExecution and beforeReadFile use it so a
 * non-matching command is not turned into an approval prompt. A human shell never runs this hook.
 * On Claude's Agent/Task tool it adds the spawn_agent hint once per session (lib/family.ts SUBAGENT_TOOL_HINT) and never blocks.
 * Its read gate also shows the Harness² stage file (harness-core/) when a Bash call is about to git commit, git push or land,
 * or when the request_pr tool is called (docs/harness2-v2.md step 1b).
 * Cursor events also feed the run's OTLP trace (lib/cursor-trace.ts); its export waits at most 1.5 s after the output.
 * Every message handed to the agent gets a read receipt, published in the background like activity.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, ownEnv, sessionLabel } from "../lib/config.ts";
import { claimInbox, publishStatus, sendMessage } from "../lib/messaging.ts";
import { childHint, exportParent, greetParent, parentLine, subagentToolHint } from "../lib/family.ts";
import { blockedHint, deniedNote } from "../lib/blocked.ts";
import { formatInbox, hookOutput, identityLine, stopOutput } from "../lib/format.ts";
import { lessonsNote } from "../lib/lessons.ts";
import { surfaceAlwaysOnNote, surfaceNote } from "../lib/harness-surface.ts";
import { currentMode, operatorPrompt, storedMode, takeModeNote } from "../lib/mode.ts";
import { SYSTEM_PROMPT_ENV } from "../lib/machine-prompt.ts";
import { decideStop, markStopRunning, noteHeld, takeHeld } from "../lib/stop.ts";
import { closeQuestion, openQuestions } from "../lib/questions.ts";
import { REQUIRE_RUN_CODE_ENV } from "../lib/code-mode.ts";
import { readsThroughRunCode } from "../lib/code-run.ts";
import { hookReadCall, storeReadDenial } from "../lib/store-read.ts";
import { recordSession, sessionName, standsDown, readOwned } from "../lib/sessions/registry.ts";
import { padText, readPad } from "../lib/pad.ts";
import { CLAUDE_SUBAGENT_TOOLS, MANAGED_ENV, MANAGED_START_REFUSED, managedDenial, managedStartAllowed, subagentDenial } from "../lib/subagent-guard.ts";
import { harnessProcess, isRunning, processStart } from "../lib/process.ts";
import { CLAIM_SETTLE_MS, STOP_GRACE_MS, WAITER_MAX_S, runWaiter, takeWaiterSlot } from "../lib/waiter.ts";
import { ON_DEMAND_LOADS, contextUsage, dropOnDemandFiles, readContext, recordInstructions, reportContext } from "../lib/usage.ts";
import { activityEvents, publishActivity } from "../lib/activity.ts";
import { compactionFields } from "../lib/compaction.ts";
import { clearFields } from "../lib/session-events.ts";
import { sendReceipts, settleReceipts } from "../lib/receipts.ts";
import { closeTerminalCards, decideApproval, decideQuestion } from "../lib/approvals.ts";
import { classifyLimit } from "../lib/limits.ts";
import { alertLimit } from "../lib/limit-alert.ts";
import { hookTrace } from "../lib/cursor-trace.ts";

const HOSTS = new Set(["claude", "codex", "cursor", "opencode", "pi"]);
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

// The stage a pre-call event is about to enter: a shell command (commit, push, land) or the request_pr tool.
// Loaded lazily: an app copy without harness-core/ (an older sandbox upload) skips stage hints instead of failing every hook.
const harnessCore = () => import("../harness-core/stage.mjs");

function callStage(key, msg, stageForCommand) {
  const call = hookReadCall(key, msg);
  if (!call) return null;
  if (/(^|_)request_pr$/.test(call.name)) return "pr";
  const command = call.input && typeof call.input === "object" ? call.input.command : undefined;
  return stageForCommand(typeof command === "string" ? command : "");
}

// The first call per session and stage is denied with the stage text; the marker file makes every later one pass.
async function stageDenial(host, key, msg, cwd, session) {
  const { resolveStage, stageForCommand } = await harnessCore();
  const stage = session ? callStage(key, msg, stageForCommand) : null;
  const found = stage ? resolveStage(stage, { cwd, env: process.env }) : null;
  if (!found) return null;
  const dir = path.join(os.tmpdir(), "harness-stage-seen");
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, `${host}-${session}-${stage}`), "", { flag: "wx" });
  } catch {
    return null;
  }
  const reason = `[harness] ${stage} stage, shown once per session: read it, then run the same command again (${found.path}):\n${found.text.slice(0, 2000)}`;
  return subagentDenial(host, reason);
}

// An ai-collab wait tool, by its MCP name (mcp__ai-collab__wait_for_answer, mcp__plugin_ai-collab_ai-collab__…) or bare name.
function holdTool(name) {
  if (typeof name !== "string") return false;
  const parts = name.split("__");
  return HOLD_TOOLS.has(parts.at(-1)) && (parts.length === 1 || parts.slice(0, -1).some((p) => p.endsWith("ai-collab")));
}

function hostArg(argv) {
  const i = argv.indexOf("--host");
  const h = i >= 0 ? String(argv[i + 1] || "") : "claude";
  return HOSTS.has(h) ? h : "claude";
}

function readStdin(limitMs = 2000) {
  return new Promise((resolve) => {
    const chunks = [];
    const timer = setTimeout(() => resolve(Buffer.concat(chunks).toString("utf8")), limitMs);
    process.stdin.on("data", (c) => chunks.push(c));
    process.stdin.on("end", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    process.stdin.on("error", () => {
      clearTimeout(timer);
      resolve("");
    });
  });
}

function emit(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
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
async function rewake(cfg, host, msg) {
  if (host !== "claude" || !cfg.session || (typeof msg.agent_id === "string" && msg.agent_id)) return;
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

let traced = null;
// Set once main() has written this Stop hook's marker; deliver() then leaves the marker to the exit handler.
let stopMarked = false;

async function main() {
  const argv = process.argv.slice(2);
  const host = hostArg(argv);
  const activityOnly = argv.includes("--activity");
  const raw = await readStdin();
  let msg;
  try {
    msg = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return emit({});
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return emit({});
  // Cursor also runs Claude Code plugins' hooks; its own registration (--host cursor) handles the event.
  if (host !== "cursor" && typeof msg.cursor_version === "string") return emit({});
  // Cursor sends workspace_roots instead of cwd and runs ~/.cursor/hooks.json hooks from the home folder.
  const roots = Array.isArray(msg.workspace_roots) ? msg.workspace_roots.filter((r) => typeof r === "string" && path.isAbsolute(r)) : [];
  const cwd = typeof msg.cwd === "string" && msg.cwd ? msg.cwd : roots[0] || process.cwd();
  msg.cwd = cwd;
  // A child agent inherits its parent's shell environment; ownEnv keeps it from taking the parent's identity.
  const env = ownEnv(process.env, host);
  const sessionId = [msg.session_id, msg.sessionId, msg.conversation_id, msg.conversationId, env.CURSOR_CONVERSATION_ID]
    .find((id) => typeof id === "string" && id.length > 0);
  const session = sessionLabel(sessionId);
  const key = String(msg.hook_event_name || msg.hookEventName || msg.event_name || "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  // File reads of the task store and state dir. Checked before config and activity so a missing project still refuses,
  // and so Cursor's shell and read hooks return {} instead of asking. Codex and Claude PreToolUse deny here too.
  const storeRead = storeReadDenial(host, key, msg);
  if (storeRead && readsThroughRunCode(env)) return emit(storeRead);
  // A managed session's native subagent or shell harness start is refused (lib/subagent-guard.ts); before standsDown, so owned Cursor sessions refuse too.
  // Codex PreToolUse runs --activity only, so its shell gate runs on every Codex hook call.
  if (argv.includes("--read-gate") || host === "codex") {
    const denied = managedDenial(host, key, msg, env, { cwd, host, session });
    if (denied) return emit(denied);
  }
  // An operator session's first Claude Agent/Task call gets the spawn_agent hint as context; the call goes ahead.
  if (argv.includes("--read-gate") && host === "claude" && key === "pretooluse" && CLAUDE_SUBAGENT_TOOLS.includes(msg.tool_name)
      && !(typeof msg.agent_id === "string" && msg.agent_id)) {
    const cfg = loadConfig(env, { cwd, host, session });
    const hint = cfg.enabled && !standsDown(cfg, { label: session }) ? await subagentToolHint(cfg).catch(() => "") : "";
    return emit(hookOutput(host, "PreToolUse", hint));
  }
  // Harness² stage hint on Codex, Cursor, OpenCode and Pi (step 1d): a deny with a reason is the only pre-call output
  // verified on all of them, so the first commit, push or land per session and stage is refused with the stage text.
  if ((argv.includes("--read-gate") || host === "codex") && host !== "claude" && (key === "pretooluse" || key === "beforeshellexecution")) {
    try {
      const denied = await stageDenial(host, key, msg, cwd, session);
      if (denied) return emit(denied);
    } catch {
      // Stage disclosure never blocks the tool call beyond its one denial; fall through unchanged.
    }
  }
  // Harness² ship-time disclosure (docs/harness2-v2.md step 1b): an agent about to commit, push or land
  // gets the stage file for that moment, resolved by the portable core (harness-core/, docs/adr/0001).
  if (argv.includes("--read-gate") && host === "claude" && key === "pretooluse"
      && (msg.tool_name === "Bash" || msg.tool_name === "mcp__plugin_ai-collab_ai-collab__request_pr")) {
    try {
      const { resolveStage, stageForCommand } = await harnessCore();
      const stage = msg.tool_name === "Bash" ? stageForCommand(msg.tool_input?.command) : "pr";
      const found = stage ? resolveStage(stage, { cwd, env: process.env }) : null;
      if (found) return emit(hookOutput(host, "PreToolUse", `[harness] ${stage} stage (${found.path}):\n${found.text.slice(0, 2000)}`));
    } catch {
      // Stage disclosure never blocks the tool call; fall through unchanged.
    }
  }
  if (argv.includes("--read-gate")) return emit({});
  // Backstop for a shell start the command check misses (bash -c, npx): a managed env without a ticket stops the harness.
  if ((key === "sessionstart" || key === "startup") && !argv.includes("--rewake")
      && !managedStartAllowed(env, harnessProcess(host) ?? { pid: process.ppid, start: processStart(process.ppid) })) {
    return emit({ continue: false, stopReason: MANAGED_START_REFUSED });
  }
  // Every Cursor run, joined project or not, records its turn for the OTLP trace (lib/cursor-trace.ts); never awaited before output.
  traced = host === "cursor" ? hookTrace(msg, { env }).catch(() => null) : null;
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
  if (argv.includes("--rewake")) return rewake(cfg, host, msg);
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

try {
  await main();
} catch {
  try { emit({}); } catch { /* stdout closed */ }
}
await traced;
