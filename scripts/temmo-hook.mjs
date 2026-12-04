#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
/**
 * Agent hook. Reads one JSON object on stdin and writes exactly one JSON object on stdout.
 * Events: SessionStart (status start + current AFK mode + inbox + the harness's learned lessons), UserPromptSubmit / PostToolUse (inbox, throttled),
 * Stop (deliver waiting messages, AFK wait, important-question hold; see lib/stop.ts), SessionEnd (status stop).
 * Every event also publishes activity (prompts, tool calls and results, assistant text; never thinking) to the
 * project's activity topic unless TEMMO_ACTIVITY=off; that publish runs alongside delivery under a 1.5 s cap.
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
 * The Claude --read-gate also allows a call that a stored signed approval is bound to, once (lib/signed-approval.ts);
 * --approval-gate runs only that check and otherwise prints {}.
 * Every message handed to the agent gets a read receipt, published in the background like activity.
 */
import fs from "node:fs";
import module from "node:module";
import os from "node:os";
import path from "node:path";

// Every hook call is a fresh node process: the on-disk compile cache spares it recompiling the TypeScript modules.
module.enableCompileCache?.();
// Only the gate's modules load up front; the compile cache must be on before them, so they load dynamically.
const { loadConfig, ownEnv, sessionLabel } = await import("../lib/config.ts");
const { CLAUDE_SUBAGENT_TOOLS, managedDenial, subagentDenial } = await import("../lib/subagent-guard.ts");
const { hookOutput } = await import("../lib/format.ts");
const { hookReadCall, storeReadDenial } = await import("../lib/store-read.ts");

const HOSTS = new Set(["claude", "codex", "cursor", "opencode", "pi"]);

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

// Set once a call passes the gate and loads lib/hook.mjs, which handles every other registration.
let hook = null;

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
  if (storeRead && (await import("../lib/code-run.ts")).readsThroughRunCode(env)) return emit(storeRead);
  // A managed session's native subagent or shell harness start is refused (lib/subagent-guard.ts); before standsDown, so owned Cursor sessions refuse too.
  // Codex PreToolUse runs --activity only, so its shell gate runs on every Codex hook call.
  if (argv.includes("--read-gate") || host === "codex") {
    const denied = managedDenial(host, key, msg, env, { cwd, host, session });
    if (denied) return emit(denied);
  }
  // A signed phone approval allows the one call it is bound to, once (lib/signed-approval.ts); after the denials above.
  const approvalGate = argv.includes("--approval-gate");
  if ((approvalGate || argv.includes("--read-gate")) && host === "claude" && key === "pretooluse" && typeof msg.tool_name === "string" && session) {
    const sa = await import("../lib/signed-approval.ts");
    const verdict = sa.takeApproval(sa.approvalsDir(env), { session, tool: msg.tool_name, input: msg.tool_input ?? {} }, { keys: sa.trustedApprovalKeys(env) });
    if (verdict.ok || approvalGate) return emit(sa.claudePreToolUse(verdict));
  }
  if (approvalGate) return emit({});
  // An operator session's first Claude Agent/Task call gets the spawn_agent hint as context; the call goes ahead.
  if (argv.includes("--read-gate") && host === "claude" && key === "pretooluse" && CLAUDE_SUBAGENT_TOOLS.includes(msg.tool_name)
      && !(typeof msg.agent_id === "string" && msg.agent_id)) {
    const [{ standsDown }, { subagentToolHint }] = await Promise.all([import("../lib/sessions/registry.ts"), import("../lib/family.ts")]);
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
      && (msg.tool_name === "Bash" || /^mcp__plugin_(?:temmo_temmo|ai-collab_ai-collab)__request_pr$/.test(msg.tool_name ?? ""))) {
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
  hook = await import("../lib/hook.mjs");
  return hook.run({ argv, host, activityOnly, msg, cwd, env, sessionId, session, key, emit });
}

try {
  await main();
} catch {
  try { emit({}); } catch { /* stdout closed */ }
}
await hook?.traced();
