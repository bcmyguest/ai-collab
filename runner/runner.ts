// Runner core: one durable "session" workflow per owned session; control calls and bus input become durable messages.
import { isProjectPaused, PROJECT_PAUSED } from "../lib/project-pause.ts";
import { adaptSqlite } from "../lib/workflows.ts";
import { concurrencyLimits, lanesFor } from "../lib/concurrency.ts";
import { START_QUEUE, countsAgainst, createStartQueue, startQueueWorkflow, type QueuedInput } from "../lib/start-queue.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { EventType } from "@ag-ui/core";
import { DOT_EVENT_MAX } from "../lib/catalog/dot.ts";
import { redactingLog, secretSeeds } from "../lib/redact.ts";
import { getPattern } from "../lib/catalog/patterns.ts";
import { activatePatternTargets, applyPatternAdvance, CALL_PREFIX, cutPatternEnter, cutPatternEntry, cutPatternLeave, cutPatternRun, failoverRole, isCallAddress, launchPatternRun, listRuns, NOTE_MAX, preparePatternRun, RUN_ID, runStatus, sessionsOfRun, settleRun } from "../lib/pattern-runs.ts";
import { staleRoles, stallLimits } from "../lib/pattern-stall.ts";
import { nudgePlan, patternNudges } from "../lib/pattern-nudge.ts";
import { checkWakePlan, checkWakeText, describeFailures, patternCheckWakes } from "../lib/pattern-checks.ts";
import { teamPrs } from "../lib/merge-sweep.ts";
import { patternWorkflowId, runIdOfPatternWorkflow, runPatternWorkflow, seedPatternRun } from "../lib/pattern-workflow.ts";
import { statePath } from "../lib/state.ts";
import { autoDefaults, MAX_BODY_CHARS, SESSION_LABEL, broadcastTopic, inboxTopic, isValidName, padRestartTokens, parentAddress, receiptsTopic, sessionLabel, stallLimitMs, startPlaceSetting } from "../lib/config.ts";
import { RESERVE_MS, ATTACHMENT_BUDGET_MS, claimInbox, markDelivered, mentionsAgent, parseEnvelope, publish, releaseOwned, reserveOwned, reservedMessage, sendMessage } from "../lib/messaging.ts";
import { openQuestions, parsePhoneReply, parseQuestionText } from "../lib/questions.ts";
import { replyDecision, APPROVAL_ID } from "../lib/approvals.ts";
import { fetchOriginEnd } from "../lib/fetch-origin.ts";
import { execRun, type LandRun } from "../lib/land.ts";
import { PR_NOTE_MAX, SANDBOX_GIT_NOTE, prRequestEnd, prState, prStatePhrase, pushSessionPr } from "../lib/sandbox-pr.ts";
import { formatInbox } from "../lib/format.ts";
import { attachmentOf, cacheAttachmentsWithin, localizedAttachment } from "../lib/attachment-cache.ts";
import { operatorVerified, streamEvents } from "../lib/messaging.ts";
import { handedOff, handOff } from "../lib/stop.ts";
import { listSessions, recordSession } from "../lib/sessions/registry.ts";
import { claudeConfirmedSince, claudeSnapshot, claudeWindowMs } from "../lib/claude-socket.ts";
import { ackTracker, busyWithPush, direct, holdRunning, PUSHED, pushSession, readDispatchLedger, readySession, writeDispatchLedger } from "../lib/deliver-push.ts";
import { MAX_ATTEMPTS } from "../lib/delivery.ts";
import { sessionIdleState } from "../lib/idle.ts";
import { opencodeRequest } from "../lib/opencode-api.ts";
import { BUILDER_START_TIMEOUT_MS, builderPaths, builderResumePrompt, stoppedBuilder, ownedBuilder, stageOwnedBuilder, claimOwnedBuilder, finishOwnedBuilder, markOwnedBuilderFailed } from "../lib/builder.ts";
import { gitRunner, pickedWorktree } from "../lib/sessions/git-refs.ts";
import { mergeIntoParent, parentBranch } from "../lib/thread-branch.ts";
import { PROMPT_MAX_CHARS, childEnv, checkPrompt, claudePermissionFor, projectRoot, worktreeNames } from "../lib/sessions/launch.ts";
import { findExecutable } from "../lib/sessions/scope.ts";
import { modelShape } from "../lib/harness.ts";
import { addSample, appendTurnUsage, turnRecords, type UsageSample } from "../lib/turn-usage.ts";
import { TURN_USAGE } from "./contract.ts";
import { parseCodeMode, resolveCodeMode } from "../lib/code-mode.ts";
import { needsDecision, openTasks } from "../lib/tasks.ts";
import { describeFinish, finishMemberBranch, landFinishRequest } from "../lib/land-member.ts";
import { listOwned, nextPermission, ownedFile, readOwned, sessionRecords, writeOwned } from "../lib/sessions/registry.ts";
import { extractConstraints, padText, readPad, recordRunnerConstraints, recordRunnerSections } from "../lib/pad.ts";
import { padFreshness } from "../lib/pad-fresh.ts";
import { createPadActivity, takeLines, trackEvent } from "../lib/pad-activity.ts";
import { modelFields } from "../lib/session-events.ts";
import { isBlockingLimit, limitFromRunError } from "../lib/limits.ts";
import { alertLimit } from "../lib/limit-alert.ts";
import { APPROVAL_REQUESTED, APPROVAL_RESOLVED, ERROR, LIMIT, NOTICE, PERMISSION_MODES, PLACES, approvalTimeoutMs, defaultPermission, eventProblem, OPENSHELL_PERMISSION, permissionSettings, runnerModeOfClaude } from "./contract.ts";
import { sessionOfCommand } from "../lib/schedule-session.ts";
import { ALLOW_HOST_AGENT_ENV } from "../lib/agent-guard.ts";
import { noSubagentEnv } from "../lib/subagent-guard.ts";
import { lessonsNote } from "../lib/lessons.ts";
import { createTurnHold } from "../lib/turn-hold.ts";
import { setupNote, setupWorktree, type WorktreeSetup } from "../lib/worktree-setup.ts";
import { REPORT_PREFIX, SPAWN_MAX_CHILDREN, SPAWN_MAX_DEPTH, ownedSelfNote, spawnBriefNote, spawnReport, spawnSelfNote } from "../lib/spawn.ts";
import { harnessSandboxName, sandboxCapRefusal, teamSandboxName } from "../lib/sandbox.ts";
import { liveBuilders, sessionsLive, sweepOrphanSandboxes } from "../lib/sandbox-sweep.ts";
import { DELIVERY, deliveryWorkflow } from "./delivery.ts";
import { isEvent, ourMetadata } from "../lib/names.ts";
import { publishApproval, publishApprovalEnd, publishEnded, publishEvent, publishReceipts } from "./publish.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- harness protocol frames, session records and runner requests are JSON
type Json = any;
/** createRunner's options; tests inject the clock, git, durable log and logger. */
type RunnerOptions = {
  projects: Json[]; adapters: Map<string, Json>; durable: Json; env?: NodeJS.ProcessEnv; git?: typeof runGit; now?: () => number;
  startGapMs?: number; approvalMs?: number; stallMs?: number; restartTokens?: number; watch?: boolean; log?: (message: string) => void; scheduleErrors?: Json[];
  scheduleEntries?: Json[]; pumpMs?: number; reapMs?: number; sweepMs?: number; delivery?: Json; startTimeoutMs?: number;
  // Receives each SpawnCap.tla action a spawn takes, with liveChildren after it; test/spawn-cap-trace.test.mjs checks the log with TLC.
  spawnTrace?: (event: { action: string; s: string; count: number; aborted?: boolean }) => void;
  // git and gh on the host for request_pr's push and PR (lib/sandbox-pr.ts); tests inject a fake gh.
  landRun?: LandRun;
  // How long a spawned child with an open PR waits for a message before the runner closes it.
  prIdleCloseMs?: number;
};

export const START_TIMEOUT_MS = 60_000;
/** A spawned child whose request_pr opened its PR closes after this long with no message to it (docs/approvals.md). */
export const PR_IDLE_CLOSE_MS = 10 * 60_000;
// While the child's turn still runs, the close checks again this often.
const PR_CLOSE_RECHECK_MS = 60_000;
export const START_GAP_MS = 10_000;
export const CLOSE_WAIT_MS = 10_000;
export const MANUAL_RUN_GAP_MS = 10_000;
export const WAKE = "wake";
// How often the runner looks for direct messages to live sessions that have no delivery workflow yet.
export const PUMP_MS = 5000;
// Steps and messages of finished workflows older than 12 h (an operator-run ntfy server's longest cache window) are pruned hourly;
// the workflow row stays as a tombstone.
export const PRUNE_AFTER_MS = 12 * 3_600_000;
const PRUNE_EVERY_MS = 3_600_000;
const CLAIM_LIMIT = 4;
const WAKE_BATCH = 20;
const WAKES_PER_TICK = 2;
// A wake send that certainly did not start a turn and says it is transient (a codex thread still closing) is retried:
// WAKE_SEND_ATTEMPTS tries in all, pausing WAKE_SEND_BACKOFF_MS doubling, capped at WAKE_SEND_BACKOFF_MAX_MS.
export const WAKE_SEND_ATTEMPTS = 3;
export const WAKE_SEND_BACKOFF_MS = 500;
export const WAKE_SEND_BACKOFF_MAX_MS = 4000;
const SEEN_WITHIN_MS = 7 * 24 * 3_600_000;
const CONFIRM_POLL_MS = 500;
const WAKE_TOPIC = "wake";
// Longest pause, in pump ticks, after a tick that met a 429 from the bus URL (only an operator-run ntfy server rate-limits).
const PUMP_BACKOFF_MAX_TICKS = 6;
const STREAM_RETRY_MAX_MS = 30_000;
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]{0,119}$/;
// Harnesses whose adapter runs a child per managed session, so the managed env marks only that session.
// OpenCode and Cursor share one process; their hooks read the owned record instead.
const MANAGED_ENV_HARNESSES = new Set(["claude", "codex"]);
// Spawned children of every harness run in OpenShell with full access, never on the host (docs/spawn-agent-spec.md, answer 6).
const SPAWN_IN_OPENSHELL = new Set(["claude", "codex", "cursor", "opencode", "pi"]);
// A worktree add that fails, most often on a name a parallel start just took, retries this many times in all.
const WORKTREE_ATTEMPTS = 4;
// A spawned child cut by a restart gets this turn instead of an "interrupted" report, up to RESTART_RESUMES times in a row.
const RESTART_RESUMES = 3;
const BRANCH_NAME = /^(?!-)[A-Za-z0-9._/-]{1,200}$/;
const RESTART_RESUME_PROMPT = "The runner restarted during your last turn. Check what you already did (git status, files, messages), then finish the task and report as before.";
// Cap for one pad freshness git call (piece 6); a hung git must not hold a wake, a restart or a turn end.
const GIT_TIMEOUT_MS = 30_000;

const fail: (status: Json, message: string) => never = (status, message) => { throw Object.assign(new Error(message), { status }); };
// Approvals off outside OpenShell is an unguarded agent on the host (lib/agent-guard.ts); only the operator's env lifts it.
const hostFullAccessAllowed = (place: Json, env: Json) => place === "openshell" || env[ALLOW_HOST_AGENT_ENV] === "1";

// This process as {pid, start}, the shape lib/process.ts isRunning checks.
function selfProcess() {
  try {
    const text = readFileSync("/proc/self/stat", "utf8");
    return { pid: process.pid, start: text.slice(text.lastIndexOf(")") + 2).split(" ")[19] };
  } catch {
    return null;
  }
}

function runGit(file: Json, args: Json, options: Json): Promise<{ code: Json; stdout: string }> {
  return new Promise((resolve) => execFile(file, args, options, (error, stdout) =>
    resolve(error ? { code: error.code ?? 1, stdout: "" } : { code: 0, stdout: String(stdout ?? "") })));
}

// Queued inputs as one run: texts joined, message ids merged.
const merge = (batch: Json) => ({ text: batch.map((i: Json) => i.text).join("\n\n"), messageIds: batch.flatMap((i: Json) => i.messageIds || []) });
// The code-mode setting a record and adapter options carry; omitted when unknown (records from before the setting).
const codeModeField = (codeMode: Json) => (typeof codeMode === "boolean" ? { codeMode } : {});

// The reaper's words for a stale role's state, in the reason it settles the run with.
const STALE_WORDS = { dead: "session gone", idle: "idle", stuck: "stuck in a turn" } as const;

function patternHandoff(reply: Json) {
  const line = reply?.trimEnd().split("\n").at(-1);
  const prefix = "PATTERN_ADVANCE ";
  if (!line?.startsWith(prefix)) return undefined;
  try {
    const { event, note } = JSON.parse(line.slice(prefix.length));
    if (typeof event === "string" && (note === undefined || typeof note === "string")) return { event, note };
  } catch { /* No valid handoff in this reply. */ }
  return undefined;
}

/** Public view of a session for the control API. */
function view(s: Json) {
  const r = s.record;
  return {
    session: r.address, harness: r.harness, project: r.project, nativeId: r.nativeId, workflowId: r.workflowId, cwd: r.cwd,
    place: r.place, status: r.status, permissionMode: r.permissionMode, ...(r.model ? { model: r.model } : {}), ...codeModeField(r.codeMode), run: r.run, lastActivityAt: s.lastActivityAt,
    ...(r.taskId ? { taskId: r.taskId } : {}), ...(r.firstTurnContext ? { firstTurnContext: r.firstTurnContext } : {}), approvals: r.approvals.map(({ id, tool, summary }: Json) => ({ id, tool, summary })), ...(r.cut ? { cut: r.cut } : {}),
  };
}

/** Claim handoff between a session workflow and its waiter. On DBOS, boot's pending() launches and
 * recovers before waiters exist, so a claim that arrives early is kept and delivered to the next take.
 * An early claim whose waiter never comes (it timed out and dropped before the claim landed) expires
 * after the TTL instead of leaking; any set or take prunes the stale entries. */
export function createClaims({ now = Date.now } = {}) {
  const EARLY_TTL_MS = 10 * 60_000;
  const waiters = new Map();
  const early = new Map(); // id → { value, at }: kept until the next take or the TTL
  function prune() {
    const at = now();
    for (const [id, entry] of early) if (at - entry.at >= EARLY_TTL_MS) early.delete(id);
  }
  return {
    take(id: Json) {
      prune();
      if (early.has(id)) return Promise.resolve(early.get(id).value);
      return new Promise((resolve) => waiters.set(id, resolve));
    },
    set(id: Json, value: Json) {
      prune();
      const resolve = waiters.get(id);
      if (resolve) { waiters.delete(id); resolve(value); }
      else early.set(id, { value, at: now() });
    },
    drop(id: Json) { waiters.delete(id); early.delete(id); },
  };
}

/** True for streamEvents' quiet-stream abort (lib/messaging.ts), a normal reconnect rather than a bus outage. */
export function isStreamIdleTimeout(error: Json): boolean {
  return error?.message === "subscription idle";
}

/** Creates the runner over project configs, a Map harness → Adapter and a durable log (lib/durable.ts). */
// The stall reaper's pass interval: a gone role fails over within about this long after its offline limit.
const REAP_MS = 60_000;
// How often the start queue re-checks its limits without an event that frees a slot.
const QUEUE_PUMP_MS = 2_000;
// How often the runner removes OpenShell sandboxes no live builder or session owns (lib/sandbox-sweep.ts).
const SWEEP_MS = 60 * 60_000;

export function createRunner({ projects, adapters, durable: rawDurable, env = process.env, git = runGit, now = Date.now, startGapMs = START_GAP_MS, approvalMs = approvalTimeoutMs(env), stallMs = stallLimitMs(env), restartTokens = padRestartTokens(env), watch = true, log: writeLog = () => {}, scheduleErrors = [], scheduleEntries = [], pumpMs = PUMP_MS, reapMs = REAP_MS, sweepMs = SWEEP_MS, delivery = {}, startTimeoutMs = START_TIMEOUT_MS, spawnTrace, landRun = execRun, prIdleCloseMs = PR_IDLE_CLOSE_MS }: RunnerOptions) {
  // Every runner log line goes out with the known secrets masked (lib/redact.ts).
  const log = redactingLog(writeLog, () => secretSeeds(env, [autoDefaults(env)?.tokenFile], projects.map((p) => (p as { token?: unknown }).token)));
  // Tests hand createRunner a raw sqlite log; the runner itself passes an openWorkflows engine. One async surface either way.
  const durable = rawDurable.isAsync === true ? rawDurable : adaptSqlite(rawDurable);
  const configs = new Map<string, Json>(projects.map((cfg: Json) => [cfg.project, cfg]));
  const traceSpawn = (action: string, parent: Json, s: string, extra: Json = {}) => spawnTrace?.({ action, s, count: liveChildren(parent), ...extra });
  const manualAt = new Map<string, Json>();
  const sessions = new Map<string, Json>();
  const claims = createClaims({ now });
  const continuing = new Set();
  // The wake gate per closed session address: a wake runs after the previous wake of that session.
  const wakeTail = new Map();
  const watchers = new AbortController();
  const proc: Json = selfProcess();
  let lastStartAt = 0;
  let pumpTimer: Json = null;
  let reapTimer: Json = null;
  let sweepTimer: Json = null;
  // Worktrees placeCwd created in this process, so only a new one runs its setup.
  const freshWorktrees = new Set<string>();
  let stopped = false;
  // The deploy drain: while it holds, no new turn starts (lib/turn-hold.ts, docs/deploy-drain.md).
  const turnHold = createTurnHold();
  let lastPruneAt = -Infinity;
  // In-memory read positions of the pump's peeks, keyed by lane, state file and topic; see recordPeek in lib/messaging.ts.
  const pumpPeeks = new Map();
  // Delivery workflow ids this runner has started or recovered; keeps the pump's sync claim filter (accept) off the async status query.
  const deliveryIds = new Set();
  let pumping = false;
  let pumpSkipTicks = 0;
  let pumpLimitStreak = 0;

  const sessionCfg = (project: Json, harness: Json, label: string) => ({ ...configs.get(project), peer: harness, session: label });
  const adapterOf = (harness: string) => adapters.get(harness) || fail(400, `No ${harness} adapter is loaded`);
  // Spawn workflow ids per parent, from the child-cap check until start() returns.
  const spawning = new Map<Json, Set<string>>();
  // Session workflow id -> harness and model, from the start-limit check until start() returns (lib/start-queue.ts).
  const opening = new Map<string, { harness: string; model?: string }>();
  // Live sessions and opening starts that count against a defaults.json concurrency.starts key.
  const inUse = (key: string) => {
    const live = [...sessions.values()].filter(({ record }) => record.status !== "ended" && countsAgainst(key, record.harness, record.model));
    const claimed = new Set(live.map(({ record }) => record.workflowId));
    return live.length + [...opening].filter(([id, start]) => !claimed.has(id) && countsAgainst(key, start.harness, start.model)).length;
  };
  const startQueue = createStartQueue({ limits: () => concurrencyLimits(env).starts, inUse });
  let queueTimer: Json = null;
  // Session workflow id -> managed, from the workflow's durable input; the owned record file is writable by the session itself.
  const managedByWorkflow = new Map();
  const ownedEnv = (managed: Json, harness: Json) => {
    const base = childEnv(env);
    // A fresh ticket per open and resume: the harness binds it at SessionStart, so a grandchild that inherits it is refused.
    return managed && MANAGED_ENV_HARNESSES.has(harness) ? { ...base, ...noSubagentEnv(harness, base) } : base;
  };
  const find = (address: string) => sessions.get(address) || fail(404, "Unknown owned session");

  // Git in a session's worktree through the injectable helper, for the pad stamp and freshness check; null without git (piece 6).
  function worktreeGit(cwd: Json) {
    const gitFile = cwd && findExecutable("git", childEnv(env).PATH);
    return gitFile ? (args: Json) => git(gitFile, ["-C", cwd, ...args], { cwd, env: childEnv(env), timeout: GIT_TIMEOUT_MS }) : null;
  }

  // The worktree HEAD to stamp the pad with; "" when git is missing or fails, and then nothing is stored (piece 6).
  async function padHead(cwd: Json): Promise<string> {
    const run = worktreeGit(cwd);
    if (!run) return "";
    const head = await run(["rev-parse", "HEAD"]).catch(() => ({ code: 1, stdout: "" }));
    return head.code === 0 ? head.stdout.trim() : "";
  }

  // The session's pad rendered for injection; "" when absent, empty, or the session opted out (roadmap stage 3, decision 5).
  // A stamp older than the worktree's HEAD prepends the freshness block; a failed git adds nothing and never throws (piece 6).
  async function sessionPad(s: Json): Promise<string> {
    if (s.record.padOff === true) return "";
    await (s.padFlush ?? Promise.resolve());
    const pad = readPad(s.cfg, s.record.address);
    const text = padText(pad);
    if (!text || typeof pad?.head !== "string" || !pad.head) return text;
    const run = worktreeGit(s.record.cwd);
    if (!run) return text;
    const fresh = await padFreshness(pad, run).catch(() => "");
    return fresh ? `${fresh}\n\n${text}` : text;
  }
  // The restart-resume prompt with the session's pad appended, when it has one.
  const resumePrompt = async (s: Json) => [RESTART_RESUME_PROMPT, await sessionPad(s)].filter(Boolean).join("\n\n");

  // The record keeps the last resume data, so a write after stop() drops the handle (a late RUN_FINISHED) still carries it.
  function save(s: Json) {
    if (s.live?.resumeData) s.record.resume = s.live.resumeData();
    writeOwned(s.cfg, s.record);
  }

  // Serializes publishes per session so rows keep their order.
  function enqueuePublish(s: Json, task: Json) {
    s.publishing = s.publishing.then(task).catch(() => {});
    return s.publishing;
  }

  // Writes the session's buffered tool-call activity into its pad once per turn end (roadmap stage 3, piece 3),
  // then stamps the worktree HEAD beside the lines so an injection can tell whether the pad went stale since (piece 6).
  function flushPadActivity(s: Json) {
    const activity = s.padActivity;
    if (!activity || s.record.padOff) return;
    const { changes, verification } = takeLines(activity);
    if (!changes.length && !verification.length) return;
    try { recordRunnerSections(s.cfg, s.record.address, { changes, verification }); } catch (error: Json) { log(`${s.record.harness}: pad activity write failed: ${error.message}`); }
    // The stamp rides after the lines: git is async, so it chains, and an injection awaits this chain before reading the pad.
    s.padFlush = (s.padFlush ?? Promise.resolve()).then(async () => {
      const head = await padHead(s.record.cwd);
      if (!head) return;
      try { recordRunnerSections(s.cfg, s.record.address, { head, stampedAt: now() }); } catch (error: Json) { log(`${s.record.harness}: pad stamp write failed: ${error.message}`); }
    });
  }

  // Writes the turn's token use, one record per role, stamped with its pattern run and node (null outside a run).
  function recordTurnUsage(s: Json) {
    const r = s.record;
    const acc: Map<string, UsageSample> = s.turnUsage ?? new Map();
    s.turnUsage = undefined;
    try {
      const records = turnRecords(acc, { harness: r.harness, model: r.model ?? null, ts: now(), run: r.patternRun ?? null, node: r.patternRole ?? null, pr: null });
      appendTurnUsage(join(s.cfg.stateDir, s.cfg.project, "turn-usage.jsonl"), records);
    } catch (error: Json) { log(`${r.harness}: turn usage write failed: ${error.message}`); }
  }

  // The latest context token count an adapter reported on STATE_DELTA (Codex); the threshold restart reads it at turn end (piece 5).
  function trackContextTokens(s: Json, e: Json) {
    if (e.type !== EventType.STATE_DELTA || !Array.isArray(e.delta)) return;
    const tokens = e.delta.find((op: Json) => op.path === "/contextTokens")?.value;
    if (Number.isSafeInteger(tokens)) s.contextTokens = tokens;
  }

  // The context size to judge a restart by: the live handle's own count (Claude), else the last count the runner saw (piece 5).
  async function contextTokensNow(s: Json): Promise<number | null> {
    try {
      const usage = await s.live?.contextUsage?.();
      if (usage && Number.isSafeInteger(usage.tokens)) return usage.tokens;
    } catch { /* the handle cannot report; fall back to the last count seen */ }
    return Number.isSafeInteger(s.contextTokens) ? s.contextTokens : null;
  }

  /**
   * Piece 5: a turn that ended over the threshold restarts the harness conversation with the task and the pad (decision 5).
   * Reached only at a turn end, and restarts only with nothing queued, no approval waiting and the session not closing.
   * At most one restart per turn; a fresh conversation still over the threshold stops the restarts for good.
   * Resolves the token count it restarted at, 0 when there is no restart.
   */
  async function restartWithPad(s: Json, wf: Json): Promise<number> {
    const r = s.record;
    if (!restartTokens || r.padOff || r.padRestart === false || s.closing || r.approvals.length) return 0;
    if (await wf.pending("input") > 0) return 0;
    const tokens = await contextTokensNow(s);
    if (tokens === null || tokens < restartTokens) { s.padRestarted = false; return 0; }
    if (s.padRestarted) {
      // The fresh conversation is still over the threshold after its first turn: restarting again would loop.
      log(`${r.address}: still over ${restartTokens} context tokens after a pad restart; not restarting this session again`);
      r.padRestart = false;
      s.padRestarted = false;
      save(s);
      return 0;
    }
    s.padRestarted = true;
    s.freshStart = true;
    // End the harness conversation and drop the handle; the fresh one must not resume the old conversation.
    await s.live?.close().catch(() => {});
    s.live = null;
    delete s.record.resume;
    delete s.contextTokens;
    save(s);
    log(`${r.address}: restarted with its pad at ${tokens} context tokens`);
    await enqueuePublish(s, () => publishEvent(s.cfg, r.harness, { type: EventType.CUSTOM, name: NOTICE, value: `restarted with the session pad at ${tokens} context tokens` }));
    return tokens;
  }

  // The context size of the session's first turn, kept on its record with its pattern role (the start-cost measure reads it).
  async function recordFirstTurnContext(s: Json): Promise<void> {
    const r = s.record;
    if (r.firstTurnContext) return;
    const tokens = await contextTokensNow(s);
    if (tokens === null) return;
    r.firstTurnContext = { tokens, role: r.patternRole ?? null, at: now() };
    save(s);
    log(`${r.address}: first-turn context ${tokens} tokens (role ${r.patternRole ?? "none"})`);
  }

  // Copies a text's rule lines into the session's pad as (brief) or (operator) lines; a failed copy never breaks a start or a delivery (piece 4).
  function recordPadConstraints(cfg: Json, address: string, source: "brief" | "operator", text: Json) {
    const lines = extractConstraints(String(text ?? ""));
    if (!lines.length) return;
    try { recordRunnerConstraints(cfg, address, { [source]: lines }); } catch (error: Json) { log(`${address}: pad constraint write failed: ${error.message}`); }
  }

  function onEvent(s: Json, e: Json) {
    // Any adapter event proves the harness is still producing; the stall watchdog reads this stamp.
    s.lastActivityAt = now();
    // A session released after its start was cancelled stays ended; its harness's late run events must not reopen it.
    if (s.released) return;
    // A stopping runner keeps the records as they stand; an event from a run still settling must not rewrite them after stop().
    if (stopped) return;
    // Once the record is ended the session is closed for good; late harness events must not reopen it on disk.
    if (s.record.status === "ended") return log(`${s.record.harness}: dropped event (session ended)`);
    const problem = eventProblem(e);
    if (problem) return log(`${s.record.harness}: dropped event (${problem})`);
    const r = s.record;
    // An event proves a harness marked offline is producing again.
    if (r.down) { delete r.down; save(s); }
    if ((e.type === EventType.RUN_STARTED || e.type === EventType.RUN_FINISHED) && e.threadId !== r.address) {
      return log(`${r.harness}: dropped event (wrong threadId)`);
    }
    const limit = e.type === EventType.CUSTOM && isEvent(e.name, LIMIT) ? e.value : e.type === EventType.RUN_ERROR ? limitFromRunError(r.harness, e.message, ourMetadata(e.metadata)) : null;
    // Token use is accumulated for the turn in progress and never published.
    if (e.type === EventType.CUSTOM && isEvent(e.name, TURN_USAGE)) {
      if (r.run || s.compacting) addSample(s.turnUsage ??= new Map(), e.value);
      return;
    }
    // The latest context token count rides here from adapters that report it (Codex); piece 5 reads it at turn end.
    trackContextTokens(s, e);
    // Tool calls feed the pad's changes and verification lines; a pad-off session never buffers them (piece 3).
    if (!r.padOff && (e.type === EventType.TOOL_CALL_CHUNK || e.type === EventType.TOOL_CALL_RESULT)) trackEvent(s.padActivity ??= createPadActivity(), e);
    switch (e.type) {
      case EventType.RUN_STARTED:
        r.status = "running";
        r.run = { id: e.runId, startedAt: now() };
        // The pattern reaper's clock: updatedAt moves on every save (a restart, a resume), a turn only here.
        r.lastTurnAt = now();
        s.turnUsage = undefined;
        s.lastReply = undefined;
        delete r.cut;
        save(s);
        break;
      case EventType.TEXT_MESSAGE_CHUNK:
        if ((r.patternRun || r.spawn) && e.role === "assistant") {
          const previous = s.lastReply?.id === e.messageId ? s.lastReply.text : "";
          s.lastReply = { id: e.messageId, text: (previous + (e.delta ?? "")).slice(-4096) };
        }
        break;
      case EventType.RUN_FINISHED:
      case EventType.RUN_ERROR:
        // The turn is over: its buffered activity reaches the pad in one write, before anything reads the session again.
        flushPadActivity(s);
        r.status = "idle";
        r.run = null;
        r.lastTurnAt = now();
        recordTurnUsage(s);
        for (const card of [...r.approvals]) closeApproval(s, card.id, "cancelled");
        save(s);
        if (e.type === EventType.RUN_ERROR) s.finished.set(ourMetadata(e.metadata).runId, { outcome: "error", message: e.message, ...(r.builder && isBlockingLimit(limit) ? { usageLimit: true } : {}) });
        else {
          const outcome = e.outcome?.type ?? "success";
          const handoff = outcome === "success" ? patternHandoff(s.lastReply?.text) : undefined;
          const landFinish = outcome === "success" && r.patternRun ? landFinishRequest(s.lastReply?.text) : undefined;
          s.finished.set(e.runId, { outcome, ...(handoff ? { handoff } : {}), ...(landFinish ? { landFinish } : {}) });
        }
        s.wake();
        break;
    }
    if (e.type === EventType.CUSTOM && isEvent(e.name, APPROVAL_REQUESTED)) {
      const request = e.value;
      const id = randomBytes(6).toString("hex");
      const card = { id, interruptId: request.interruptId, tool: request.toolCallName, summary: request.summary };
      r.approvals.push(card);
      s.pending.set(id, { ...card, questions: request.questions });
      save(s);
      // An unanswered card is denied after approvalMs.
      const timer = setTimeout(() => respond(r.address, id, { decision: "deny" }).catch((error: Json) => log(`approval timeout failed: ${error.message}`)), approvalMs);
      timer.unref();
      s.timers.set(id, timer);
      enqueuePublish(s, () => publishApproval(s.cfg, r.harness, { ...card, questions: request.questions }, approvalMs).catch((error: Json) => log(`approval publish failed: ${error.message}`)));
      return;
    }
    if (e.type === EventType.CUSTOM && isEvent(e.name, APPROVAL_RESOLVED)) {
      const card = r.approvals.find((a: Json) => a.interruptId === e.value.interruptId);
      if (card) closeApproval(s, card.id, e.value.reason);
      return;
    }
    // A harness limit. A builder is retried by its supervisor, so it does not also raise a choice card.
    // Any other session starts the configured fallback (Cursor DeepSeek unless defaults say otherwise) and does not ask.
    // A pattern role fails over inside its run instead (failoverMember), so its replacement stays a member of the run.
    if (limit && r.patternRun && isBlockingLimit(limit)) s.patternLimit = `usage limit: ${String(e.message ?? limit.windowName ?? limit.window ?? "reached").slice(0, 200)}`;
    else if (limit && !r.builder && !r.patternRun) enqueuePublish(s, () => alertLimit(s.cfg, { harness: r.harness, limit, auto: true }).catch((error: Json) => log(`limit alert failed: ${error.message}`)));
    const system = e.type === EventType.RUN_STARTED && s.systemPrompt === true;
    if (e.type === EventType.RUN_STARTED) delete s.systemPrompt;
    enqueuePublish(s, () => publishEvent(s.cfg, r.harness, e, { system }));
  }

  function closeApproval(s: Json, id: Json, reason: Json) {
    if (!s.record.approvals.some((a: Json) => a.id === id)) return;
    s.record.approvals = s.record.approvals.filter((a: Json) => a.id !== id);
    s.pending.delete(id);
    clearTimeout(s.timers.get(id));
    s.timers.delete(id);
    save(s);
    enqueuePublish(s, () => publishApprovalEnd(s.cfg, id, reason).catch(() => {}));
  }

  // The adapter context; events wait for the holder's session, which exists once the session is claimed.
  function contextFor(holder: Json, harness: string, signal: Json) {
    return {
      signal,
      log: (message: Json) => log(`${harness}: ${message}`),
      emit: (e: Json) => (holder.s ? onEvent(holder.s, e) : log(`${harness}: event before claim dropped`)),
      exited: (reason: string) => { if (holder.s) harnessDown(holder.s, reason, true); },
    };
  }

  // The workflow's durable input decides; with no workflow row, fail closed on the owned record or the registry entry.
  function managedFor(record: Json) {
    const known = managedByWorkflow.get(record.workflowId);
    if (known !== undefined) return known;
    if (record.managed === true) return true;
    const cfg = configs.get(record.project);
    return Boolean(cfg?.enabled && listSessions(cfg).some((e) => e.id === record.address && e.managed === true));
  }

  // The in-memory session for a claimed record; built fresh on every workflow execution, replay included.
  function runtime(wf: Json, record: Json, holder: Json) {
    if (managedFor(record)) record.managed = true;
    else delete record.managed;
    // A fresh execution holds no handle, so an offline mark from before it no longer describes a harness.
    delete record.down;
    let wakeAll = () => {};
    const s: Json = {
      record, workflowId: wf.id, cfg: sessionCfg(record.project, record.harness, record.label), live: holder.live || null, pending: new Map(), timers: new Map(),
      publishing: Promise.resolve(), finished: new Map(), signal: wf.signal, lastActivityAt: now(),
      wake: () => wakeAll(),
      changed: () => new Promise<void>((resolve) => { wakeAll = resolve; }),
    };
    for (const card of record.approvals) s.pending.set(card.id, card);
    holder.s = s;
    sessions.set(record.address, s);
    // A session restored after a restart has no handle: its adapter rebuilds the sandbox claim the restart lost.
    if (!holder.live && record.status !== "ended") {
      try { adapters.get(record.harness)?.restore?.(record, contextFor(holder, record.harness, wf.signal), ownedEnv(record.managed, record.harness)); } catch (error: Json) { log(`${record.harness}: could not restore ${record.address}: ${error.message}`); }
    }
    return s;
  }

  // The live handle, resuming the native session for the next input when this execution has none (after a restart).
  // A sandboxed pattern member's LAND_FINISH: the host checks and finishes its run branch; the result goes to its timeline.
  async function finishSandboxedMember(s: Json, staged: Json, request: Json) {
    const { project, harness, patternRun } = s.record;
    try {
      if (request.error) throw new Error(request.error);
      const handle = await liveHandle(s, staged);
      const result = await finishMemberBranch({
        record: s.record, run: runStatus(patternConfig(project), patternRun), root: projectRoot(project, env),
        proof: request.proof, tasks: openTasks(project, env),
        syncBack: () => (handle.syncBack ? handle.syncBack() : Promise.reject(new Error(`${harness} cannot copy sandbox work to the host`))),
      });
      await enqueuePublish(s, () => publishEvent(s.cfg, harness, { type: EventType.CUSTOM, name: NOTICE, value: "land finish: " + describeFinish(result) }));
    } catch (error: Json) {
      await enqueuePublish(s, () => publishEvent(s.cfg, harness, { type: EventType.CUSTOM, name: ERROR, value: "land finish refused: " + error.message }));
    }
  }

  async function liveHandle(s: Json, staged?: Json) {
    if (s.live) return s.live;
    if (s.record.status === "ended") fail(409, "The owned session has ended");
    if (s.record.builder && !staged) fail(409, "The builder sandbox session requires its staged launcher");
    const adapter = adapterOf(s.record.harness);
    if (adapter.capabilities.resume === "none") fail(409, `${s.record.harness} sessions cannot resume`);
    s.resuming ??= (async () => {
      // The harness's SessionStart reads this record, so the disk must already show the live status the runner holds.
      save(s);
      // The owned record's /permission value first, else the registry entry's (setNextPermission), for this resume only.
      const cfg = configs.get(s.record.project);
      const claudePermission = s.record.claudePermission ?? (cfg ? nextPermission(cfg, { id: `${s.record.harness}#${s.record.label}`, label: s.record.label }) : undefined);
      // A threshold restart takes the adapter's fresh-conversation path when it has one; the handle must not resume the old transcript (piece 5).
      const fresh = s.freshStart === true && typeof adapter.restart === "function";
      s.live = await (fresh ? adapter.restart : adapter.resume).call(adapter,
        { ...s.record, ...(claudePermission ? { claudePermission } : {}), allowFullAccess: hostFullAccessAllowed(s.record.place, env) },
        contextFor({ s }, s.record.harness, s.signal), ownedEnv(s.record.managed, s.record.harness), staged);
      // A fresh conversation lives under a new native id; the record keeps pointing at what the next resume must open.
      if (fresh) { s.freshStart = false; if (s.live?.nativeId) s.record.nativeId = s.live.nativeId; }
      save(s);
      return s.live;
    })().finally(() => { s.resuming = null; });
    return s.resuming;
  }

  // Resolves when runId ends. A close that found the record running with no run stops the wait: no run event will come.
  async function waitRun(s: Json, runId: string) {
    for (;;) {
      if (s.finished.has(runId)) return s.finished.get(runId);
      if (s.closedWithoutRun && !s.record.run) return cutRun(s, runId, "closed with no run in flight");
      if (s.signal.aborted) throw s.signal.reason;
      await Promise.race([s.changed(), new Promise((_, reject) => s.signal.addEventListener("abort", () => reject(s.signal.reason), { once: true }))]);
    }
  }

  // Marks a run the runner can no longer finish as interrupted and closes its approvals; never resends.
  async function cutRun(s: Json, runId: string | null, reason: Json) {
    const r = s.record;
    for (const card of [...r.approvals]) closeApproval(s, card.id, "cancelled");
    r.cut = { runId: runId || "unsent", at: now(), reason };
    r.status = "idle";
    r.run = null;
    save(s);
    await enqueuePublish(s, () => publishEvent(s.cfg, r.harness, {
      type: EventType.RUN_FINISHED, threadId: r.address, runId: runId || "unsent",
      outcome: { type: "cancelled" }, metadata: { temmo: { reason } },
    }));
    return { outcome: "cancelled", cut: true };
  }

  // A harness that exited, or went silent past stallMs, shows offline with the reason; its input waits for restart().
  function harnessDown(s: Json, reason: string, gone: boolean) {
    if (stopped || s.released || s.closing || s.record.status === "ended") return;
    if (gone) s.live = null;
    s.record.down = { reason, at: now() };
    save(s);
    log(`${s.record.address}: offline: ${reason}`);
  }

  // Resolves when restart() clears the offline mark; rejects when the session's workflow is cancelled.
  function restarted(s: Json): Promise<void> {
    return new Promise((resolve, reject) => {
      s.onRestart = resolve;
      s.signal.addEventListener("abort", () => reject(s.signal.reason), { once: true });
    });
  }

  async function endSession(s: Json, reason: Json) {
    delete s.record.down;
    for (const card of [...s.record.approvals]) closeApproval(s, card.id, "cancelled");
    if (s.live) await s.live.close().catch(() => {});
    else await Promise.resolve(adapters.get(s.record.harness)?.release?.(s.record)).catch((error: Json) => log(`${s.record.harness}: could not release ${s.record.address}: ${error.message}`));
    s.live = null;
    const wasLive = s.record.status !== "ended";
    s.record.status = "ended";
    s.record.run = null;
    if (wasLive && s.record.spawn) traceSpawn(s.released ? "ReleaseCancelled" : "End", s.record.parent, s.record.workflowId);
    save(s);
    startQueue.pump();
    await recordSession(s.cfg, { id: s.record.nativeId, cwd: s.record.cwd, harness: s.record.harness, event: "ended" })
      .catch((error: Json) => log(`${s.record.harness}: could not record ${s.record.address} ended: ${error.message}`));
    await enqueuePublish(s, () => publishEnded(s.cfg, s.record.harness, reason));
    return { ended: reason };
  }

  // A spawned child's run ended: its parent gets the result as a direct message from the child (lib/spawn.ts spawnReport).
  async function reportToParent(s: Json, finished: Json) {
    const reply = finished?.outcome === "success" ? s.lastReply?.text ?? "" : finished?.message ?? "";
    const text = finished?.merge ? `${finished.merge}\n${reply}` : reply;
    await sendMessage(s.cfg, s.record.parent, spawnReport(s.record.address, finished?.outcome ?? "unknown", text))
      .catch((error: Json) => log(`spawn report failed: ${error.message}`));
  }

  // The branch checked out where the parent runs now: its owned record, else its registry entry (hooks keep cwd current).
  async function parentCheckoutBranch(project: Json, parent: Json): Promise<string | null> {
    const cwd = sessions.get(parent)?.record.cwd ?? listSessions(configs.get(project)).find((e: Json) => e.id === parent)?.cwd;
    const run = cwd && hostGit();
    return run ? parentBranch(run, cwd) : null;
  }

  // Git on the host as lib/sessions/git-refs.ts runs it, or null when git is missing.
  function hostGit() {
    const gitFile = findExecutable("git", childEnv(env).PATH);
    return gitFile ? gitRunner(gitFile, childEnv(env)) : null;
  }

  // Merges a spawned child's commits into the branch it was cut from; a failure becomes the report line, never a throw.
  // An OpenShell child's commits come back to its host worktree first; its branch stays as the sandbox has it (docs/threads.md).
  async function mergeChild(s: Json): Promise<string> {
    const run = hostGit();
    if (!run) return "not merged: git is not installed";
    const boxed = s.record.place === "openshell";
    try {
      if (boxed) {
        if (!s.live?.syncBack) return `not merged: ${s.record.harness} cannot copy sandbox work to the host`;
        await s.live.syncBack();
      }
      return await mergeIntoParent(run, s.record.cwd, s.record.spawn.mergeInto, { keepBranch: boxed });
    } catch (error: Json) {
      return `not merged: ${error.message}`;
    }
  }

  // An OpenShell session's commits reach its host worktree branch when each turn ends, so the operator lands that branch
  // by name like any worktree session's, or the agent opens its PR with request_pr. Pattern members (land finish), builders
  // and spawned children with a merge target (mergeChild) land their own way; a child on its own branch lands here.
  // Uncommitted work stays in the sandbox; a failure is noted once per distinct reason.
  async function landTurn(s: Json) {
    const r = s.record;
    if (r.place !== "openshell" || r.builder || r.patternRun || r.spawn?.mergeInto || !s.live?.syncBack) return;
    try {
      const landed = await s.live.syncBack({ commitsOnly: true });
      delete s.landNote;
      if (typeof landed !== "number" || landed < 1) return;
      const branch = (await hostGit()?.(["rev-parse", "--abbrev-ref", "HEAD"], r.cwd))?.stdout.trim();
      const where = branch && branch !== "HEAD" ? `branch ${branch}` : r.cwd;
      await enqueuePublish(s, () => publishEvent(s.cfg, r.harness, { type: EventType.CUSTOM, name: NOTICE, value: `landed ${landed} commit${landed === 1 ? "" : "s"} from the sandbox on ${where}${branch && branch !== "HEAD" ? `; open its PR with: temmo land request ${branch}` : ""}` }));
    } catch (error: Json) {
      const note = `not copied to the host worktree yet: ${error.message}`;
      if (s.landNote === note) return;
      s.landNote = note;
      await enqueuePublish(s, () => publishEvent(s.cfg, r.harness, { type: EventType.CUSTOM, name: NOTICE, value: note }));
    }
  }

  // request_pr from a session this runner owns: its sandbox commits come to its host worktree branch first, then the host
  // pushes that branch (never main or master) and opens or updates its PR; the URL goes to the channel and to the agent.
  // A session this runner does not own, or one in the project root, is answered not-owned and gets the operator card.
  async function openSessionPr(cfg: Json, topic: string, address: string, id: string, note: string) {
    const answer = (reason: string, extra: Json = {}) =>
      publish(cfg, topic, prRequestEnd(cfg, id, { reason: reason as Json, ...extra }), { title: "PR request" }).catch(() => undefined);
    const s = sessions.get(address);
    if (!s || s.record.status === "ended") return void await answer("not-owned", { why: `no live runner session ${address}` });
    if (s.record.place === "folder") return void await answer("not-owned", { why: "this session runs in the project checkout, which has no branch of its own" });
    if (s.openingPr) return void await answer("failed", { why: "a PR request is already running for this session" });
    s.openingPr = true;
    await answer("accepted");
    try {
      const boxed = s.record.place === "openshell";
      const opened = await pushSessionPr({
        cwd: s.record.cwd, note, run: landRun,
        ...(boxed ? { syncBack: async () => {
          if (!s.live?.syncBack) throw new Error(`${s.record.harness} cannot copy sandbox work to the host`);
          await s.live.syncBack({ commitsOnly: true });
        } } : {}),
      });
      log(`${address}: ${opened.created ? "opened" : "updated"} ${opened.url} from ${opened.branch}`);
      // Armed before the answer: a message sent once the requester has the answer finds the timer to cancel.
      if (s.record.spawn) armPrClose(cfg, s, opened.url);
      await answer("done", opened);
      await sendMessage(cfg, "all", `PR ${opened.created ? "opened" : "updated"} for ${address} from ${opened.branch}: ${opened.url}`)
        .catch((error: Json) => log(`${address}: could not post the PR link: ${error.message}`));
    } catch (error: Json) {
      await answer("failed", { why: error?.message || String(error) });
    } finally {
      s.openingPr = false;
    }
  }

  // A spawned child with its PR open has finished its task: unless a message reaches it within prIdleCloseMs, the runner
  // closes it, which frees its sandbox and child slot; the branch and PR stay. A turn still running closes once idle.
  function armPrClose(cfg: Json, s: Json, url: string) {
    clearTimeout(s.prClose);
    const address = s.record.address;
    const fire = async () => {
      s.prClose = undefined;
      if (stopped || s.record.status === "ended" || s.closing) return;
      if (s.record.status === "running") {
        s.prClose = setTimeout(fire, Math.min(prIdleCloseMs, PR_CLOSE_RECHECK_MS));
        s.prClose.unref?.();
        return;
      }
      const minutes = Math.round(prIdleCloseMs / 60_000);
      log(`${address}: closing; no message came in ${minutes} min since its PR ${url}`);
      await close(address).catch((error: Json) => log(`${address}: PR idle close failed: ${error.message}`));
      const state = prStatePhrase(await prState(url, { run: landRun }));
      await sendMessage(cfg, s.record.parent, `${REPORT_PREFIX} ${address} closed: its PR ${url} ${state} and no message came in ${minutes} min`)
        .catch((error: Json) => log(`${address}: could not tell its parent about the close: ${error.message}`));
    };
    s.prClose = setTimeout(fire, prIdleCloseMs);
    s.prClose.unref?.();
  }

  // The folder a session runs in: the project root, a fresh worktree, or (OpenShell) a worktree the sandbox syncs.
  async function placeCwd(project: Json, harness: string, place: Json, patternRun: Json, pick: Json = {}) {
    let root;
    try { root = projectRoot(project, env); } catch (error: Json) { fail(400, error.message); }
    if (place === "folder") return root;
    const adapter = adapterOf(harness);
    if (!(adapter.capabilities.places ?? ["folder", "worktree"]).includes(place)) fail(400, `${harness} owned sessions cannot use place ${place} yet`);
    if (pick.existing) return pick.existing;
    const base = patternRun ? { name: "team-" + patternRun, branch: "team/" + patternRun } : worktreeNames(harness, now());
    const gitFile = findExecutable("git", childEnv(env).PATH);
    if (!gitFile) fail(500, "git is not installed");
    if (patternRun && existsSync(join(root, ".claude", "worktrees", base.name, ".git"))) return join(root, ".claude", "worktrees", base.name);
    // Names have one-second resolution and parallel spawns skip the start gap, so a failed add retries under a fresh suffix.
    let code: Json = 0;
    for (let attempt = 0; attempt < WORKTREE_ATTEMPTS; attempt++) {
      const suffix = attempt === 0 || patternRun ? "" : "-" + randomBytes(3).toString("hex");
      const cwd = join(root, ".claude", "worktrees", base.name + suffix);
      code = (await git(gitFile, ["-C", root, "worktree", "add", "-b", pick.branch ?? base.branch + suffix, cwd, ...(pick.base ? [pick.base] : [])], { cwd: root, env: childEnv(env) })).code;
      if (code === 0) {
        freshWorktrees.add(cwd);
        return cwd;
      }
      if (patternRun) break;
    }
    fail(500, `git worktree add exited ${code}`);
  }

  // A picked base (resolved to a sha), new branch or existing worktree, checked against the project's git; worktree starts only.
  async function startPick(project: Json, place: Json, given: Json) {
    const named = Object.values(given).some((value) => value !== undefined && value !== null && value !== "");
    if (!named) return {};
    if (place !== "worktree") fail(400, "base, branch and worktreePath need place worktree");
    let root;
    try { root = projectRoot(project, env); } catch (error: Json) { fail(400, error.message); }
    const picked = await pickedWorktree(root, given, childEnv(env));
    if (picked.error) fail(400, picked.error);
    return picked;
  }

  /**
   * The place a start gets when the caller names none: defaults.json startPlace (default openshell) when this harness's
   * adapter can run there and openshell is installed, else the project folder. A Codex adapter that cannot stage its
   * own sandbox runs in OpenShell only as a builder.
   */
  function defaultPlace(harness: string) {
    const preferred = startPlaceSetting(env);
    if (preferred === "folder") return "folder";
    const places = adapterOf(harness).capabilities.places ?? ["folder", "worktree"];
    if (!places.includes(preferred)) return "folder";
    if (preferred !== "openshell") return preferred;
    if (!openshellStarts(harness)) return "folder";
    return openshellInstalled() ? "openshell" : "folder";
  }

  function openshellInstalled() {
    const bin = env.TEMMO_OPENSHELL_BIN || "openshell";
    return Boolean(bin.startsWith("/") ? existsSync(bin) : findExecutable(bin, childEnv(env).PATH));
  }

  // Codex in OpenShell needs a launcher: a builder's, or one its adapter stages itself (capabilities.openshellStarts).
  function openshellStarts(harness: string) {
    return harness !== "codex" || adapterOf(harness).capabilities.openshellStarts === true;
  }

  function checkOpenShellLaunch(harness: string, place: Json, builder?: Json) {
    if (place === "openshell" && !builder && !openshellStarts(harness)) {
      fail(400, "Codex OpenShell starts require a tracked builder to prepare the launcher");
    }
  }

  // The durable session workflow: place → open → claim, then one run.send/run.wait pair per input until closed.
  async function sessionWorkflow(wf: Json, input: Json) {
    const { project, harness, place, permissionMode, model, codeMode, taskId, patternRun, patternRole, builder, continuation, managed, parent, spawn, padOff, padRestart, pick } = input;
    managedByWorkflow.set(wf.id, managed === true);
    // Fields a managed or spawned session adds to its owned record; none for an operator start.
    const family = { ...(managed ? { managed: true } : {}), ...(parent ? { parent } : {}), ...(spawn ? { spawn } : {}), ...(padOff ? { padOff: true } : {}), ...(padRestart === false ? { padRestart: false } : {}) };
    checkOpenShellLaunch(harness, place, builder);
    const adapter = adapterOf(harness);
    const holder: Json = { s: null, live: null };
    const staged = builder && await wf.step("builder.stage", async () => {
      try {
        return await stageOwnedBuilder(builder, env, log);
      } catch (error: Json) {
        return { failed: error.message };
      }
    });
    if (staged?.failed) {
      await wf.step("builder.fail", () => finishOwnedBuilder(builder, null, 1, env, log, staged.failed));
      return { ended: staged.failed };
    }
    // A worktree this start created also gets its setup (a team's shared one already has it; an OpenShell one syncs into the
    // sandbox). The step records {cwd, setup} then, and a plain cwd otherwise, as runs recorded before setup existed did.
    const placed: Json = await wf.step("place", async () => {
      const dir = builder?.worktree ?? continuation?.worktree ?? await placeCwd(project, harness, place, patternRun, pick);
      if (place !== "worktree" || !freshWorktrees.delete(dir)) return dir;
      return { cwd: dir, setup: await setupWorktree(dir, projectRoot(project, env), { env: childEnv(env) }) };
    });
    const cwd = typeof placed === "string" ? placed : placed.cwd;
    const setup: WorktreeSetup = typeof placed === "string" ? { ran: false } : placed.setup;
    if (setup.ran) log(`${harness}: worktree setup in ${cwd}: ${setup.ok ? "ok" : "failed"} (${setup.detail.split("\n")[0]})`);
    const opened = await wf.step("open", async () => {
      // An adapter that starts its child before returning (Claude) calls beforeStart with the native id: the owned record exists first.
      let openingLabel;
      const beforeStart = (nativeId: Json) => {
        const childLabel = sessionLabel(nativeId);
        openingLabel = childLabel;
        writeOwned(sessionCfg(project, harness, childLabel), {
          v: 1, label: childLabel, address: `${harness}#${childLabel}`, workflowId: wf.id, harness, nativeId, project, cwd, place, permissionMode,
          ...(model ? { model } : {}), ...(patternRun ? { patternRun } : {}), ...(patternRole ? { patternRole } : {}), ...codeModeField(codeMode), ...(taskId ? { taskId } : {}), ...family, status: "starting", run: null, approvals: [], createdAt: now(),
        });
      };
      const options = { project, cwd, place, permissionMode, permission: permissionSettings(harness, permissionMode, place).settings, env: ownedEnv(managed, harness), allowFullAccess: hostFullAccessAllowed(place, env), beforeStart, ...(model ? { model } : {}), ...(patternRun ? { patternRun } : {}), ...codeModeField(codeMode), ...(managed ? { managed: true } : {}) };
      try {
        holder.live = await adapter.open(staged ? { ...options, cwd: staged.workdir, sandboxArgv: staged.argv } : options, contextFor(holder, harness, wf.signal));
      } catch (error: Json) {
        if (continuation && openingLabel) {
          const cfg = sessionCfg(project, harness, openingLabel);
          const record = readOwned(cfg, openingLabel);
          if (record) writeOwned(cfg, { ...record, status: "ended" });
        }
        if (builder || continuation) return { failed: error.message };
        throw error;
      }
      return { nativeId: holder.live.nativeId };
    }, builder ? {} : { onCut: () => ({ failed: "the runner stopped while the session opened" }) });
    if (opened.failed) {
      // An open cut short by the cancel is the spec's aborted Check: the start ends without a session.
      if (spawn && wf.signal.aborted) traceSpawn("Check", parent, wf.id, { aborted: true });
      if (builder) await wf.step("builder.fail", () => finishOwnedBuilder(builder, staged, 1, env, log, opened.failed));
      return { ended: opened.failed };
    }
    const label = sessionLabel(opened.nativeId);
    const cfg = sessionCfg(project, harness, label);
    const claim = await wf.step("claim", async () => {
      const record: Json = {
        v: 1, label, address: `${harness}#${label}`, workflowId: wf.id, harness, nativeId: opened.nativeId, project, cwd, place, permissionMode,
        ...(model ? { model } : {}), ...(patternRun ? { patternRun } : {}), ...(patternRole ? { patternRole } : {}), ...codeModeField(codeMode), ...(taskId ? { taskId } : {}), ...family, status: "idle", run: null, approvals: [], createdAt: now(),
      };
      try {
        // A continuation or spawn whose start timed out was cancelled; it must not claim a session nobody waits for.
        if (continuation || spawn) wf.signal.throwIfAborted();
        if (spawn) traceSpawn("Check", parent, wf.id, { aborted: false });
        if (builder) {
          await claimOwnedBuilder(builder, record.address, env);
          record.builder = builder.id;
        }
        writeOwned(cfg, record);
        if (continuation) await openTasks(project, env).update(taskId, { owner: record.address, status: "building" });
      } catch (error: Json) {
        if (continuation || spawn) writeOwned(cfg, { ...record, status: "ended" });
        if (spawn && wf.signal.aborted) traceSpawn("Check", parent, wf.id, { aborted: true });
        // A cancel aborts with the string "cancel", which has no message.
        if (builder || continuation || spawn) return { failed: String(error?.message ?? error) };
        throw error;
      }
      return null;
    });
    if (claim?.failed) {
      await holder.live?.close().catch(() => {});
      if (builder) await wf.step("builder.fail", () => finishOwnedBuilder(builder, staged, 1, env, log, claim.failed));
      return { ended: claim.failed };
    }
    const s = runtime(wf, readOwned(cfg, label) || fail(500, "owned record missing"), holder);
    if (spawn && !wf.replaying) traceSpawn("Register", parent, wf.id);
    await recordSession(cfg, { id: opened.nativeId, cwd, harness, event: "owned", proc, ...(parent ? { parent } : {}), ...(place === "openshell" ? { sandbox: true } : {}) })
      .catch((error: Json) => log(`${harness}: could not record ${s.record.address} owned: ${error.message}`));
    if (!wf.replaying) await enqueuePublish(s, () => publishEvent(cfg, harness, { type: EventType.CUSTOM, name: NOTICE, value: `owned session started (${permissionMode})` }));
    claims.set(wf.id, s);
    // The brief's rule lines join the pad once at start (roadmap stage 3, piece 4); a pad-off session records nothing.
    if (!padOff) recordPadConstraints(cfg, s.record.address, "brief", input.prompt);
    const finishBuilder = (finished?: Json) => wf.step("builder.finish", async () => {
      await s.live?.close().catch(() => {});
      s.live = null;
      await finishOwnedBuilder(builder, staged, finished?.outcome === "success" ? 0 : 1, env, log, undefined, finished?.usageLimit, wf.signal);
    });
    // Harness² phase 3: a host session gets the lesson note through the hook's SessionStart context; only an OpenShell
    // sandbox, whose hooks cannot read the library on the host, carries it in the first prompt.
    const sandboxLessons = place === "openshell" ? input.lessons ?? "" : "";
    // The hook stands down for an owned session, so the prompt is where it learns its own address. A team member may replace
    // another session whose label its brief names (a takeover), so its first prompt names its own; a builder's brief is fixed.
    const selfNote = () => (s.record.spawn ? spawnSelfNote(s.record.address) : builder ? "" : ownedSelfNote(s.record.address));
    const member = Boolean(s.record.managed || patternRun);
    // Every OpenShell session but a builder learns how its work leaves the sandbox: it has no remote (lib/sandbox-pr.ts).
    const gitNote = place === "openshell" && !builder ? SANDBOX_GIT_NOTE : "";
    let next: Json = { text: input.prompt + (spawn || member ? selfNote() : "") + sandboxLessons + gitNote + setupNote(setup), messageIds: [], system: input.system ?? Boolean(builder || patternRun) };
    let unread: Json[] = [];
    // fyi input never starts a turn: an fyi-only batch waits here and runs ahead of the next other input.
    let held: Json[] = [];
    for (;;) {
      if (!next) {
        const batch = await wf.recv("input", { all: true });
        if (batch.some((i: Json) => i.close)) {
          s.closing = true;
          unread = [...held, ...batch.filter((i: Json) => !i.close)];
          break;
        }
        if (batch.every((i: Json) => i.fyi)) {
          held.push(...batch);
          continue;
        }
        next = merge([...held, ...batch]);
        held = [];
      }
      const turn = next;
      next = null;
      // A spawned child reports each run inside its steps, so the step sequence (the DBOS golden) is unchanged.
      const reports = Boolean(s.record.spawn && s.record.parent);
      const cut = async (runId: string | null, reason: Json) => {
        const result = await cutRun(s, runId, reason);
        if (builder) return { ...result, resumeBuilder: true };
        if (!reports) return result;
        s.record.restartResumes = (s.record.restartResumes || 0) + 1;
        save(s);
        return s.record.restartResumes <= RESTART_RESUMES ? { ...result, resumeChild: true } : result;
      };
      // A child that resumes keeps its parent waiting on the real result instead of an "interrupted" report.
      const reportCut = async (done: Json) => {
        if (reports && !done.resumeChild) await reportToParent(s, { outcome: "interrupted" });
        return done;
      };
      // Outside the step, so the recorded step sequence is unchanged: input to an offline harness waits for its restart,
      // and input that arrives while a deploy drains waits for the restarted runner.
      if (turnHold.state().holding) await turnHold.admit(s.signal);
      if (s.record.down) await restarted(s);
      const sent = await wf.step("run.send", async () => {
        try {
          const handle = await liveHandle(s, staged);
          while (s.switchingModel) await s.switchingModel.catch(() => {});
          s.record.status = "running";
          s.lastActivityAt = now();
          save(s);
          const { system, ...message } = turn;
          s.systemPrompt = system;
          const { runId } = await handle.send(message);
          publishReceipts(s.cfg, turn.messageIds);
          return { runId };
        } catch (error: Json) {
          delete s.systemPrompt;
          if (s.signal.aborted) throw error;
          s.record.status = "idle";
          save(s);
          await enqueuePublish(s, () => publishEvent(s.cfg, harness, { type: EventType.CUSTOM, name: ERROR, value: `input not delivered: ${error.message}` }));
          if (reports) await reportToParent(s, { outcome: "error", message: `input not delivered: ${error.message}` });
          // A pattern role whose harness refuses input fails over inside this step, so the recorded step sequence is unchanged.
          if (patternRun && await failoverMember(s, `input not delivered: ${error.message}`)) return { error: error.message, replaced: true };
          return { error: error.message };
        }
      }, { onCut: async () => reportCut(await cut(null, "runner restarted before the harness accepted the input")) });
      // The cut may fall after the harness accepted the input, so the resend asks the child to check before redoing it.
      if (sent.replaced) break;
      if (sent.resumeChild) {
        next = { ...turn, text: `${await resumePrompt(s)}\n\nThe input of that turn, in case it never arrived:\n${turn.text}` };
        continue;
      }
      if (!sent.runId && !builder) continue;
      const interrupted = () => cut(sent.runId, "runner restarted");
      const finished = sent.runId && await wf.step("run.wait", async () => {
        const done = builder && !s.live ? await interrupted() : await waitRun(s, sent.runId);
        // Inside run.wait, so the recorded op sequence is unchanged; before the handoff, so the next role finds the PR or packet.
        if (patternRun && done?.landFinish) await finishSandboxedMember(s, staged, done.landFinish);
        if (done && !done.cut) await landTurn(s);
        if (reports && done?.outcome === "success" && s.record.spawn?.mergeInto) done.merge = await mergeChild(s);
        if (reports) await reportToParent(s, done);
        // Piece 5: the threshold restart is decided inside this step, so a replay answers from the recorded result.
        if (done?.outcome === "success") await recordFirstTurnContext(s);
        // A turn that hands off does not restart: the restart's continue below would skip its handoff.
        if (done?.outcome === "success" && !done.handoff && await restartWithPad(s, wf)) done.restart = true;
        // A pattern role whose turn errored or hit a usage limit continues on the next model of its fallback chain.
        const stopped = patternRun && done && !done.cut ? (done.outcome === "error" ? `turn failed: ${done.message ?? "error"}` : s.patternLimit) : undefined;
        delete s.patternLimit;
        if (stopped && await failoverMember(s, stopped)) done.replaced = true;
        if (patternRun && done && !done.cut && !done.replaced) await nudgeMember(s, done, turn);
        return done;
      }, { onCut: async () => reportCut(await interrupted()) });
      if (finished?.replaced) break;
      if (finished?.resumeChild) {
        next = { text: await resumePrompt(s), messageIds: [], system: true };
        continue;
      }
      if (finished?.nudge) {
        next = { text: finished.nudge, messageIds: [], system: true };
        continue;
      }
      if (finished?.restart) {
        // The fresh conversation opens on the original task and the pad. It runs under a new native id, so the self note
        // names the address the runner and registry keep, not a label derived from that id.
        const task = input.prompt + selfNote() + sandboxLessons + gitNote;
        next = { text: [task, await sessionPad(s)].filter(Boolean).join("\n\n"), messageIds: [], system: true };
        continue;
      }
      if (finished && !finished.cut && s.record.restartResumes) {
        delete s.record.restartResumes;
        save(s);
      }
      if (sent.resumeBuilder || finished?.resumeBuilder) {
        next = { text: builderResumePrompt(input.prompt), messageIds: [], system: true };
        continue;
      }
      if (builder) {
        await finishBuilder(finished);
        return wf.step("close", () => endSession(s, "builder finished"));
      }
      if (patternRun && finished?.handoff) {
        await wf.step("pattern.advance", async () => {
          try {
            await advancePattern({ project, id: patternRun, caller: s.record.address, ...finished.handoff });
          } catch (error: Json) {
            await enqueuePublish(s, () => publishEvent(cfg, harness, { type: EventType.CUSTOM, name: ERROR, value: "handoff rejected: " + error.message }));
          }
          return null;
        }, { onCut: () => null });
      }
    }
    if (builder) await finishBuilder();
    const ended = await wf.step("close", () => endSession(s, s.replacedBy ? `replaced by ${s.replacedBy}` : "closed by the operator"));
    // Input batched with the close: direct messages wake the ended session, unless it is a closed spawned child or
    // they are all fyi; the rest are reported undelivered.
    const wakes = !builder && !s.record.spawn && unread.some((i: Json) => i.wake && !i.fyi);
    const woken = wakes ? unread.flatMap((i: Json) => (i.wake ? [i.wake] : [])) : [];
    if (woken.length) await startWake(project, s.record.address, woken);
    if (!wf.replaying && unread.some((i: Json) => !wakes || !i.wake)) await enqueuePublish(s, () => publishEvent(cfg, harness, { type: EventType.CUSTOM, name: ERROR, value: "input not delivered: the session closed first" }));
    return ended;
  }

  // A registry entry online in a process other than this runner: the user resumed the session outside the runner.
  const outsideOnline = (entry: Json) => entry.online === true && entry.pid !== proc?.pid;
  const seenOutside = (cfg: Json, address: string) => listSessions(cfg).some((e) => e.id === address && outsideOnline(e));

  // The owned record an adopted session gets from its registry entry: closed until the wake runs.
  function adoptedRecord(workflowId: string, project: Json, label: string, a: Json) {
    return {
      v: 1, label, address: `${a.harness}#${label}`, workflowId, harness: a.harness, nativeId: a.nativeId, project, cwd: a.cwd,
      place: "folder", permissionMode: defaultPermission(a.harness, "folder"), ...(a.model ? { model: a.model } : {}), ...(a.managed === true ? { managed: true } : {}),
      status: "ended", run: null, approvals: [], createdAt: now(),
    };
  }

  // Starts a wake for messages to one closed session; messages that arrive while it runs join its queue instead.
  async function startWake(project: Json, address: string, messages: Json, { adopt = null }: { adopt?: Json } = {}) {
    const id = `${WAKE}:${address}:${messages.at(-1).id}`;
    const started = await durable.startWorkflowOnce(WAKE, id, { project, address, messages, ...(adopt ? { adopt } : {}) });
    return started ? id : null;
  }

  // Wakes a closed session for its queued direct messages: one run takes every unseen message queued before it starts.
  // An adopted session (closed, not owned yet) gets its owned record from its registry entry first. Wakes of one address
  // run one after another; messages that arrive during a run take one more run, so one run covers each batch.
  async function wakeWorkflow(wf: Json, input: Json) {
    const { project, address, messages: first, adopt = null } = input;
    const [harness, label] = address.split("#");
    // An adopted record's workflowId is this wake's id, so its managed flag is this wake's durable input.
    if (adopt) managedByWorkflow.set(wf.id, adopt.managed === true);
    if (!adapters.has(harness)) return { status: "no-adapter", error: `no ${harness} adapter yet` };
    const previous = wakeTail.get(address);
    const gate: Json = { id: wf.id, release: () => {}, done: null };
    gate.done = new Promise<void>((resolve) => { gate.release = resolve; });
    wakeTail.set(address, gate);
    let finished = false;
    try {
      if (previous) await previous.done;
      // A wake started while the session workflow closes waits for that close, which writes the ended record.
      const closing = sessions.get(address);
      if (closing?.closing && closing.workflowId !== wf.id) await durable.result(closing.workflowId).catch(() => {});
      const cfg = sessionCfg(project, harness, label);
      const scfg = { ...configs.get(project), peer: harness, session: label };
      if (adopt) {
        // Seen online outside the runner: the user resumed the session, so the hooks and live delivery take its messages.
        if (await wf.step("adopt.check", () => seenOutside(cfg, address))) return { status: "skipped-online" };
        await wf.step("adopt", () => {
          if (!readOwned(cfg, label)) writeOwned(cfg, adoptedRecord(wf.id, project, label, { ...adopt, harness }));
          return null;
        });
      }
      const record: Json = readOwned(cfg, label) || fail(500, `no owned record for ${address}`);
      const holder: Json = { s: null, live: null };
      const s = runtime(wf, record, holder);
      s.woken = true;
      // The pad goes before the first turn's messages only: later batches of the same wake already sit in the context.
      const pad = await sessionPad(s);
      let firstTurn = true;
      for (let batch = first; ; ) {
        // A deploy draining the runner holds the batch unreserved; the restarted runner wakes the session with it.
        if (turnHold.state().holding) await turnHold.admit(s.signal);
        // Reserved under this workflow's id before the turn: the hooks and the waiter skip these messages.
        let got;
        for (let tries = 0; ; tries += 1) {
          got = await wf.step("wake.reserve", () => reserveOwned(scfg, batch.map((m: Json) => m.id), { owner: wf.id }));
          if (!got.busy || tries >= 4) break;
          await wf.sleep(1000);
        }
        batch = batch.filter((m: Json) => got.owned.includes(m.id)).map((m: Json) => reservedMessage(scfg, m)).filter(Boolean);
        if (!batch.length) break;
        const shown = await cacheAttachmentsWithin(scfg, batch, { budgetMs: ATTACHMENT_BUDGET_MS });
        const inbox = formatInbox(shown as Json[], { session: label, peer: harness });
        const text = firstTurn ? [pad, inbox].filter(Boolean).join("\n\n") : inbox;
        firstTurn = false;
        const messageIds = batch.map((m: Json) => m.id);
        const sent = await wf.step("wake.send", async () => {
          // A harness that refused the turn without starting it and says the session is still closing (a codex thread
          // unloading just after the session ended) gets bounded retries, each on a freshly resumed handle. Not
          // checkpointed: a cut during a retry runs the normal onCut, which releases the batch for the hooks.
          for (let attempt = 1; ; attempt += 1) {
            try {
              s.record.status = "idle";
              await recordSession(cfg, { id: record.nativeId, cwd: record.cwd, harness, event: "owned", proc })
                .catch((error: Json) => log(`${harness}: could not record ${record.address} owned: ${error.message}`));
              const handle = await liveHandle(s);
              while (s.switchingModel) await s.switchingModel.catch(() => {});
              s.record.status = "running";
              s.lastActivityAt = now();
              save(s);
              const { runId } = await handle.send({ text, messageIds });
              await markDelivered(scfg, messageIds);
              publishReceipts(cfg, messageIds);
              return { runId, ...(attempt > 1 ? { attempts: attempt } : {}) };
            } catch (error: Json) {
              if (s.signal.aborted) throw error;
              s.record.status = "ended";
              save(s);
              const retry = !error.mayHaveStarted && error.retryable === true && attempt < WAKE_SEND_ATTEMPTS;
              if (retry) {
                // A refused handle is bound to the thread that refused: drop it and let the next attempt resume afresh.
                s.live = null;
                log(`${harness}: wake send attempt ${attempt} refused, retrying: ${error.message}`);
                await wf.pause(Math.min(WAKE_SEND_BACKOFF_MS * 2 ** (attempt - 1), WAKE_SEND_BACKOFF_MAX_MS));
                continue;
              }
              if (error.mayHaveStarted) {
                // The harness may have taken the turn: the batch is delivered, never resent.
                await markDelivered(scfg, messageIds);
                await enqueuePublish(s, () => publishEvent(cfg, harness, { type: EventType.CUSTOM, name: ERROR, value: `woken session may have taken the message; not resent: ${error.message}` }));
              } else {
                await releaseOwned(scfg, messageIds, wf.id);
                const tried = attempt > 1 ? ` after ${attempt} attempts` : "";
                await enqueuePublish(s, () => publishEvent(cfg, harness, { type: EventType.CUSTOM, name: ERROR, value: `woken session did not take the message${tried}: ${error.message}` }));
              }
              return { error: error.message, ...(attempt > 1 ? { attempts: attempt } : {}) };
            }
          }
        }, {
          // Never resent: a cut wake marks its run interrupted, closes the session, and releases its messages to the hooks.
          onCut: async () => {
            const out = await cutRun(s, null, "runner restarted before the harness accepted the message");
            s.record.status = "ended";
            save(s);
            await releaseOwned(scfg, messageIds, wf.id);
            return out;
          },
        });
        if (!sent.runId) break;
        await wf.step("wake.wait", () => waitRun(s, sent.runId), { onCut: () => cutRun(s, sent.runId, "runner restarted") });
        // Keep the recorded "wake.more" step from before the recv-all change: a wake replaying its
        // second+ batch meets that row at this sequence position, and a recv here threw NonDeterminismError.
        const more = await wf.step("wake.more", async () => (await wf.pending(WAKE_TOPIC)) > 0);
        if (!more) break;
        // Non-blocking recv-all: the backlog (empty included) decides whether another turn runs.
        batch = await wf.recv(WAKE_TOPIC, { all: true, timeoutSeconds: 0 });
        if (!batch.length) break;
      }
      const result = await wf.step("wake.close", () => endSession(s, "closed again after a message"));
      finished = true;
      return result;
    } finally {
      gate.release();
      if (wakeTail.get(address) === gate) wakeTail.delete(address);
      // A finished wake hands any message that arrived after its last check to a new wake.
      if (finished) {
        const late = await wf.recv(WAKE_TOPIC, { all: true, timeoutSeconds: 0 });
        if (late.length) await startWake(input.project, address, late, { adopt: input.adopt ?? null });
      }
    }
  }

  // Delivery to live sessions the runner does not own: the deps of runner/delivery.ts, each overridable through `delivery`.
  const acks = ackTracker();
  // Claude confirmation handles of unconfirmed pushes, by message id, while this runner lives.
  const inflight = new Map();
  const openCodeActive = async () => {
    const probe = await opencodeRequest("GET", "/api/session/active", { env });
    return probe.ok ? new Set(Object.keys(probe.body?.data ?? probe.body ?? {})) : null;
  };
  // A reservation outlives the Claude watch window, so the watch never runs on an expired reservation.
  const reserveTtlMs = Math.max(RESERVE_MS, claudeWindowMs(env) + 30_000);
  const deliveryDeps = {
    now,
    claim: claimInbox,
    scfgOf: (project: Json, session: Json) => ({ ...configs.get(project), peer: session.peer, session: session.session }),
    sessionOf: (project: Json, address: string) => {
      const cfg = configs.get(project);
      return (cfg && listSessions(cfg).find((s) => s.id === address && s.online)) || null;
    },
    probe: (session: Json) => (session.harness === "opencode" ? openCodeActive() : null),
    ready: async (session: Json, active: Json, project: Json) => readySession(session, active, { env, idle: sessionIdleState, cfg: configs.get(project) ?? null }),
    held: (session: Json, scfg: Json) => holdRunning(session, scfg),
    handOff: (scfg: Json, messages: Json) => handOff(scfg, messages),
    handedOff: (scfg: Json, id: Json) => handedOff(scfg, id),
    busy: async (session: Json, active: Json) => busyWithPush(session, active),
    reserve: (scfg: Json, ids: Json, { owner, allowSeen = false }: Json) => reserveOwned(scfg, ids, { owner, allowSeen, ttlMs: reserveTtlMs }),
    release: (scfg: Json, ids: Json, owner: Json) => releaseOwned(scfg, ids, owner),
    markDelivered: (scfg: Json, ids: Json) => markDelivered(scfg, ids),
    snapshot: (session: Json) => (session.harness === "claude" ? claudeSnapshot(session, { env }) : null),
    push: async (session: Json, { text, urgent, ids }: Json) => {
      const result = await pushSession(session, text, { urgent, ids }, { env });
      if (result.status === "unconfirmed") inflight.set(ids[0], result);
      return { status: result.status };
    },
    awaitConfirm: (id: Json, session: Json, snap: Json) => {
      const result = inflight.get(id);
      inflight.delete(id);
      return result?.watch ? result.watch() : claudeConfirmedSince(snap, [id]);
    },
    // Polls the transcript for the whole confirm and watch window; Claude only, other harnesses never confirm.
    waitConfirmed: async (session: Json, ids: Json, snap: Json) => {
      if (session.harness !== "claude") return false;
      const until = Date.now() + claudeWindowMs(env);
      for (;;) {
        if (claudeConfirmedSince(snap, ids)) return true;
        if (Date.now() >= until) return false;
        await delay(CONFIRM_POLL_MS);
      }
    },
    confirmedSince: (session: Json, ids: Json, snap: Json) => (session.harness === "claude" ? claudeConfirmedSince(snap, ids) : false),
    acked: async (project: Json, address: string, message: Json) => {
      const topics = new Set([receiptsTopic(project), broadcastTopic(project), inboxTopic(project, address.split("#")[0])]);
      if (typeof message.from === "string" && message.from) topics.add(inboxTopic(project, message.from.split("#")[0]));
      await acks.refresh(configs.get(project), topics);
      return acks.acked(message.id, address);
    },
    reservedMessage,
    textFor: async (scfg: Json, message: Json, attemptNo: Json) => {
      const shown = attemptNo > 1 ? { ...message, attempt: attemptNo, attempts: MAX_ATTEMPTS } : message;
      const [cached] = await cacheAttachmentsWithin(scfg, [shown], { budgetMs: ATTACHMENT_BUDGET_MS });
      return formatInbox([cached as Json], { session: scfg.session, peer: scfg.peer });
    },
  };
  const deps = { ...deliveryDeps, ...delivery };
  durable.register(DELIVERY, deliveryWorkflow(deps));
  durable.register(WAKE, wakeWorkflow);

  // An expect-reply message the dispatcher delivered keeps its redelivery: its ledger entry becomes a delivery workflow.
  async function migrateLedger(cfg: Json, started: Json) {
    const entries = readDispatchLedger(cfg);
    const left = { ...entries };
    for (const [msgId, e] of Object.entries(entries)) {
      if (!e || typeof e !== "object" || !e.message || typeof e.address !== "string") continue;
      const id = `${DELIVERY}:${e.address}:${msgId}`;
      const run = await durable.startWorkflowOnce(DELIVERY, id, { project: cfg.project, address: e.address, message: e.message, redeliver: { pushes: e.attempts ?? 1, firstAt: e.firstAt } });
      // Any existing run (cut, expired or skipped) counts: the ledger entry is spent and the pump must stop re-claiming it.
      const known = run || Boolean(await durable.status(id));
      if (known) { deliveryIds.add(id); delete left[msgId]; }
      if (run) started.push(id);
    }
    if (Object.keys(left).length !== Object.keys(entries).length) writeDispatchLedger(cfg, left);
  }

  // Stalled-turn watchdog: a running session silent past stallMs tells its parent once per stall, or the operator's
  // project channel when it has none; a new adapter event re-arms it. A channel post wakes no session unless it @mentions one.
  function noticeStalledTurns() {
    for (const s of sessions.values()) {
      if (s.record.status !== "running") continue;
      const idle = now() - s.lastActivityAt;
      if (idle <= stallMs || s.stallNotifiedAt === s.lastActivityAt) continue;
      s.stallNotifiedAt = s.lastActivityAt;
      const minutes = Math.max(1, Math.floor(idle / 60_000));
      const stalled = `${s.record.address} has had no activity for ${minutes} minute${minutes === 1 ? "" : "s"}; its turn may be stalled.`;
      harnessDown(s, `no harness activity for ${minutes} minute${minutes === 1 ? "" : "s"}`, false);
      const sent = s.record.parent
        ? sendMessage(s.cfg, s.record.parent, `${REPORT_PREFIX} ${stalled}`)
        : publish(s.cfg, broadcastTopic(s.cfg.project), `${stalled} Stop it with: temmo interrupt ${s.record.address}`, { title: "temmo: stalled turn" });
      void sent.catch((error: Json) => log(`stall notice failed: ${error.message}`));
    }
  }

  /**
   * Starts a delivery workflow per direct message to each live, non-owned session, and at most WAKES_PER_TICK wakes per
   * tick for closed, non-owned sessions seen in the last 7 days. Finished workflows older than PRUNE_AFTER_MS are pruned
   * hourly. Resolves the started workflow ids.
   */
  async function pumpDeliveries() {
    noticeStalledTurns();
    // Ticks never overlap; after a tick that met a 429 the pump skips 1, 2, 4 ... ticks, up to PUMP_BACKOFF_MAX_TICKS.
    if (pumping) return [];
    if (pumpSkipTicks > 0) {
      pumpSkipTicks -= 1;
      return [];
    }
    pumping = true;
    try {
      const limited = new Set();
      const started = await pumpTick(limited);
      pumpLimitStreak = limited.size ? pumpLimitStreak + 1 : 0;
      pumpSkipTicks = limited.size ? Math.min(2 ** (pumpLimitStreak - 1), PUMP_BACKOFF_MAX_TICKS) : 0;
      return started;
    } finally {
      pumping = false;
    }
  }

  async function pumpTick(limited: Json) {
    const started = [];
    if (now() - lastPruneAt >= PRUNE_EVERY_MS) {
      lastPruneAt = now();
      await durable.prune([DELIVERY, WAKE, START_QUEUE], now() - PRUNE_AFTER_MS);
    }
    let wakes = 0;
    // One poll per topic and read position per tick, shared by every session that reads it; a 429 skips its topic for the tick. One tick time keeps first reads on one position.
    const memo = { poll: new Map(), limited, now: now() };
    const live = { ...memo, peek: { cursors: pumpPeeks, lane: "live" } };
    const wake = { ...memo, peek: { cursors: pumpPeeks, lane: "wake" } };
    const known = new Set();
    for (const cfg of configs.values()) {
      if (!cfg.enabled) continue;
      await migrateLedger(cfg, started);
      known.add(statePath(cfg));
      for (const session of listSessions(cfg)) {
        known.add(statePath({ ...cfg, peer: session.peer, session: session.session }));
        const owned = sessions.get(session.id);
        // An adopted session that its user resumed outside the runner loses its owned record; live delivery serves it.
        if (owned && session.online && outsideOnline(session) && owned.record.workflowId?.startsWith(`${WAKE}:`) && owned.record.status === "ended") {
          sessions.delete(session.id);
          rmSync(ownedFile(cfg, owned.record.label), { force: true });
        }
        if (sessions.has(session.id)) continue;
        const scfg = deps.scfgOf(cfg.project, session);
        if (session.online) {
          if (!PUSHED.has(session.harness)) continue;
          const fresh = (m: Json) => !deliveryIds.has(`${DELIVERY}:${session.id}:${m.id}`);
          const messages = await deps.claim(scfg, { commit: false, limit: CLAIM_LIMIT, accept: (m: Json) => direct(m) && fresh(m), ...live }).catch(() => []);
          for (const message of messages) {
            const id = `${DELIVERY}:${session.id}:${message.id}`;
            // A false return means the id already has a run (cut, expired or skipped): remember it too, or the same
            // messages are re-claimed every tick and starve the session once they leave the boot seed window.
            const startedNow = await durable.startWorkflowOnce(DELIVERY, id, { project: cfg.project, address: session.id, message });
            deliveryIds.add(id);
            if (startedNow) started.push(id);
          }
          continue;
        }
        // Resume adapters include Cursor; keep reporting missing adapters for live-push harnesses.
        const canWake = adapters.has(session.harness) || PUSHED.has(session.harness);
        if (!canWake || (session.seenAt as number) < now() - SEEN_WITHIN_MS || wakes >= WAKES_PER_TICK || wakeTail.has(session.id)) continue;
        const messages = await deps.claim(scfg, { commit: false, limit: WAKE_BATCH, accept: (m: Json) => direct(m) && m.to === session.id, ...wake }).catch(() => []);
        if (!messages.length) continue;
        // managed comes from the registry the hook wrote at an authorised start; the wake's durable input then carries it.
        const adopt = { nativeId: session.sessionId, cwd: session.cwd, ...(session.model ? { model: session.model } : {}), ...(session.managed === true ? { managed: true } : {}) };
        const id = await startWake(cfg.project, session.id, messages, { adopt });
        if (id) { started.push(id); wakes += 1; }
      }
    }
    // Read positions of sessions that are gone are dropped; a session that comes back re-reads from its committed cursor.
    for (const key of pumpPeeks.keys()) if (!known.has(key.split("\n")[1])) pumpPeeks.delete(key);
    return started;
  }

  /** Delivery and wake workflows, newest first, for the UI and the operator. */
  async function deliveries() {
    const rows = [...await durable.listNamed(DELIVERY, 100), ...await durable.listNamed(WAKE, 100)].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 100);
    return { deliveries: rows.map((r) => ({
      id: r.id, kind: r.name === WAKE ? "wake" : "delivery", status: r.status, address: r.input?.address ?? null,
      messageId: r.input?.message?.id ?? r.input?.messages?.at(-1)?.id ?? null, outcome: r.output?.status ?? null, error: r.error ?? null, updatedAt: r.updatedAt,
    })) };
  }

  durable.register("session", sessionWorkflow);

  /**
   * Starts an owned session; resolves {status:"started", session, nativeId, workflowId, detail}. A start that would pass a
   * concurrency.starts limit resolves {status:"queued", queueId, ...} instead and runs from the start queue when a slot
   * frees; queued is that queue entry's id when it does.
   */
  async function start(request: Json = {}, patternRun?: Json, continuation?: Json, queued?: string) {
    let { project, harness, prompt, model, place: named, permissionMode, claudePermission, codeMode, taskId, builder: builderId, system = true, managed: managedInput, parent, spawn, pad, padRestart, base: pickBase, branch: pickBranch, worktreePath, mergeInto, ownBranch: ownBranchInput, patternRole }: Json = request;
    if (!configs.has(project)) fail(400, "Unknown project");
    const spawned = spawn === true;
    const depth = spawned ? spawnDepth(configs.get(project), parent) : 0;
    if (isProjectPaused(configs.get(project))) fail(409, PROJECT_PAUSED);
    const adapter = adapterOf(harness);
    const place = spawned && SPAWN_IN_OPENSHELL.has(harness) ? "openshell" : named ?? defaultPlace(harness);
    // Full access is granted only inside the container, so a missing OpenShell refuses the spawn instead of a host fallback.
    if (spawned && SPAWN_IN_OPENSHELL.has(harness) && !openshellInstalled()) {
      fail(409, `spawn_agent runs ${harness} children in OpenShell with full access, and OpenShell is not installed on the runner host (set TEMMO_OPENSHELL_BIN or install openshell)`);
    }
    if (!PLACES.includes(place)) fail(400, "Unknown start place");
    // One branch per thread: a child spawned without a worktree of its own (spawn_agent worktree false) starts from its
    // parent's thread branch and merges back; a worktree: true child keeps its own branch from the default base and opens
    // its own PR with request_pr (docs/threads.md).
    const branchChild = spawned && (place === "worktree" || place === "openshell");
    const ownBranch = spawned && ownBranchInput === true;
    if (branchChild && !ownBranch && mergeInto === undefined && !pickBase && !pickBranch && !worktreePath) {
      const branch = await parentCheckoutBranch(project, parent);
      if (branch) [pickBase, mergeInto] = [branch, branch];
    }
    if (ownBranch && mergeInto !== undefined) fail(400, "a child on its own branch has no merge target");
    if (mergeInto !== undefined && (!branchChild || typeof mergeInto !== "string" || !BRANCH_NAME.test(mergeInto))) fail(400, "mergeInto needs a spawned worktree or OpenShell child and a branch name");
    // An OpenShell session runs in a worktree too, so it may name one (a tag posted in a thread names the thread's).
    const pick = await startPick(project, branchChild || place === "openshell" ? "worktree" : place, { base: pickBase, branch: pickBranch, worktreePath });
    // OpenShell is the boundary: every harness there runs with approvals off, whatever mode the caller named.
    // An unnamed Claude start takes the configured claudePermissionMode when it names a runner mode.
    // A non-Claude start maps claudePermission through runnerModeOfClaude when the adapter supports the mode.
    // Members (pattern, continuation, spawned, managed) default to auto; operator starts default to supervised.
    const member = Boolean(patternRun || continuation || spawned || managedInput === true);
    const claude = harness === "claude" && place !== "openshell" && permissionMode === undefined ? claudePermissionFor(harness, configs.get(project), env, { setting: claudePermission ?? (member ? "auto" : undefined) }) : {};
    if (claude.error) fail(400, claude.error);
    if (claude.flag && !runnerModeOfClaude(claude.flag)) fail(400, `claudePermissionMode ${claude.flag} has no runner mode; use default, acceptEdits, auto or bypassPermissions`);
    const configuredMode = claude.flag ? runnerModeOfClaude(claude.flag) : null;
    const mapped = harness === "claude" || typeof claudePermission !== "string" ? null : runnerModeOfClaude(claudePermission);
    const mappedMode = mapped && adapter.capabilities.permissionModes.includes(mapped) ? mapped : null;
    const memberMode = adapter.capabilities.permissionModes.includes("auto") ? "auto" : defaultPermission(harness, place);
    const mode = place === "openshell" ? OPENSHELL_PERMISSION : permissionMode ?? configuredMode ?? mappedMode ?? (member ? memberMode : "supervised");
    checkMode(harness, mode, place);
    const checked: Json = checkPrompt(spawned && typeof prompt === "string" ? spawnBriefNote(prompt, parent) : prompt);
    if (checked.error) fail(400, checked.error);
    // The self note joins the first prompt once the address is known; every label is 16 hex digits, so its length is known now.
    const selfNote = spawned ? spawnSelfNote(`${harness}#${"0".repeat(16)}`).length : builderId === undefined && (managedInput === true || patternRun) ? ownedSelfNote(`${harness}#${"0".repeat(16)}`).length : 0;
    // An OpenShell session's first prompt also carries the sandbox git note (lib/sandbox-pr.ts).
    const notes = selfNote + (place === "openshell" && builderId === undefined ? SANDBOX_GIT_NOTE.length : 0);
    if (checked.text.length + notes > PROMPT_MAX_CHARS) fail(400, `The brief is ${checked.text.length + notes - PROMPT_MAX_CHARS} characters over the ${PROMPT_MAX_CHARS}-character first prompt once the spawn notes are added`);
    if (model !== undefined && (typeof model !== "string" || !MODEL.test(model))) fail(400, "Invalid model name");
    if (codeMode !== undefined && parseCodeMode(codeMode) === undefined) fail(400, "codeMode must be on or off");
    if (pad !== undefined && typeof pad !== "boolean") fail(400, "pad must be true or false");
    if (padRestart !== undefined && typeof padRestart !== "boolean") fail(400, "padRestart must be true or false");
    if (taskId !== undefined) {
      if (typeof taskId !== "string" || !taskId) fail(400, "Invalid task id");
      if (!openTasks(project, env).list().some(task => task.id === taskId)) fail(400, "Unknown task in this project");
    }
    let builder: Json;
    if (builderId !== undefined) {
      if (harness !== "codex" || place !== "openshell" || !taskId) fail(400, "A builder requires Codex, OpenShell and a task");
      try { builder = ownedBuilder(project, builderId, env); } catch (error: Json) { fail(400, error.message); }
      if (builder.task !== taskId || builder.phase !== "starting") fail(409, "Builder already started or task mismatch");
    }
    checkOpenShellLaunch(harness, place, builder);
    // A builder passed the cap at `builder start`; any other OpenShell start that would add a sandbox is checked here.
    if (place === "openshell" && !builder) {
      // Only a Cursor team role gets the team sandbox; a Claude role runs in the project box aic-cl-<project>.
      const capped = await sandboxCapRefusal({ openshell: env.TEMMO_OPENSHELL_BIN || "openshell", env, name: patternRun && harness === "cursor" ? teamSandboxName(project, patternRun) : harnessSandboxName(harness, project) });
      if (capped) fail(409, capped);
    }
    // Spawns skip the gap; the per-parent child cap bounds their rate. A queued start passed the gap when it was queued.
    if (!patternRun && !builder && !spawned && !queued && now() - lastStartAt < startGapMs) fail(429, "Wait 10 seconds between starts");
    if (!patternRun && !builder && !spawned && !queued) lastStartAt = now();
    const workflowId = queued ? queuedSessionId(queued) : `session-${randomUUID()}`;
    // From the handoff to opening.set nothing awaits: the queue's reservation and the parent's queued child become this
    // start's opening entry and spawning entry in one step (spec/tla/SpawnCap.tla Dequeue).
    if (queued) startQueue.handoff(queued);
    if (spawned && liveChildren(parent) >= SPAWN_MAX_CHILDREN) {
      traceSpawn("Refuse", parent, workflowId);
      fail(429, `this session already has ${SPAWN_MAX_CHILDREN} live spawned agents`);
    }
    // At a harness or harness:model limit the start waits in the durable start queue; a builder or a continuation holds a
    // worktree its caller waits on, so it counts but never waits.
    const waitsOn = queued || builder || continuation ? [] : startQueue.waitsOn(harness, model);
    if (waitsOn.length) return await enqueueStart(request, patternRun, { harness, model, parent: spawned ? parent : null, waitsOn });
    if (spawned) {
      const ids = spawning.get(parent) ?? new Set<string>();
      spawning.set(parent, ids.add(workflowId));
      traceSpawn(queued ? "Dequeue" : "Admit", parent, workflowId);
    }
    opening.set(workflowId, { harness, ...(model ? { model } : {}) });
    const managed = Boolean(builder || patternRun || continuation || spawned || managedInput === true);
    // Harness² phase 3: the note rides in the workflow input so a replay sends the same first prompt; the workflow appends it only for an OpenShell sandbox.
    const lessons = lessonsNote(configs.get(project)?.stateDir, project, harness, env);
    const claimed = claims.take(workflowId);
    const timer = new AbortController();
    const timeout = builder ? BUILDER_START_TIMEOUT_MS : startTimeoutMs;
    let run = null;
    let cancelled = false;
    let outcome = "OpenFail";
    try {
      run = durable.startWorkflow("session", workflowId, { project, harness, place, permissionMode: mode, prompt: checked.text, ...(lessons ? { lessons } : {}), system: Boolean(builder || patternRun) || system !== false, ...(continuation ? { continuation } : {}), ...(builder ? { builder } : {}), ...(taskId ? { taskId } : {}), ...(model ? { model } : {}), ...(patternRun ? { patternRun } : {}), ...(patternRole ? { patternRole } : {}), ...(Object.keys(pick).length ? { pick } : {}), codeMode: resolveCodeMode(codeMode, env), ...(managed ? { managed: true } : {}), ...(spawned ? { parent, spawn: { depth, ...(mergeInto ? { mergeInto } : {}) } } : {}), ...(pad === false ? { padOff: true } : {}), ...(padRestart === false ? { padRestart: false } : {}) });
      if (builder) watchBuilderFailure(workflowId, run);
      const ended = run.then((out: Json) => fail(502, `${harness} session ended at once: ${out?.ended || "no reason"}`));
      ended.catch(() => {});
      const s = await Promise.race([
        claimed,
        ended,
        delay(timeout, null, { signal: timer.signal }).then(() => fail(504, `${harness} did not open within ${timeout / 1000} s`)),
      ]);
      outcome = "Return";
      return { status: "started", session: s.record.address, nativeId: s.record.nativeId, workflowId, ...(taskId ? { taskId } : {}), ...(spawned ? { cwd: s.record.cwd } : {}), detail: `${harness} owned session started` };
    } catch (error: Json) {
      // A start the caller was told failed must not leave a child running: a continuation or a spawn is cancelled.
      if ((continuation || spawned) && error.status === 504) {
        cancelled = true;
        if (spawned) traceSpawn("Timeout", parent, workflowId);
        await durable.cancel(workflowId).catch((cancelError: Json) => log(`could not cancel ${workflowId}: ${cancelError.message}`));
        // A claim that passed its abort check just before the cancel leaves a live record; end it once the workflow stops.
        run?.catch(() => {}).finally(() => releaseCancelled(project, workflowId));
      }
      if (error.status) throw error;
      throw Object.assign(new Error(`${harness} failed to start: ${error.message}`), { status: 502 });
    } finally {
      timer.abort();
      claims.drop(workflowId);
      opening.delete(workflowId);
      startQueue.pump();
      if (spawned) {
        const drop = () => {
          const ids = spawning.get(parent);
          ids?.delete(workflowId);
          if (ids?.size === 0) spawning.delete(parent);
          traceSpawn(cancelled ? "Settle" : outcome, parent, workflowId);
        };
        // A cancelled spawn whose claim passed its abort check registers later, so it counts until its workflow stops (spec/tla/SpawnCap.tla).
        if (cancelled && run) run.catch(() => {}).finally(drop);
        else drop();
      }
    }
  }

  // A spawn's depth below its parent, refusing a bad parent and a chain past SPAWN_MAX_DEPTH.
  // The parent label is self-asserted, so it must name a live session: an owned one, or a registry entry whose process runs.
  function spawnDepth(cfg: Json, parent: Json) {
    if (typeof parent !== "string" || parentAddress({ TEMMO_PARENT: parent }) !== parent) fail(400, "Invalid parent address");
    const owned = sessions.get(parent);
    const live = owned ? owned.record.status !== "ended" : listSessions(cfg).some((e) => e.id === parent && e.online);
    if (!live) fail(409, "spawn parent is not a live session");
    const depth = (sessions.get(parent)?.record.spawn?.depth ?? 0) + 1;
    if (depth > SPAWN_MAX_DEPTH) fail(409, "spawn depth limit reached");
    return depth;
  }

  // Ends whatever session a cancelled start's workflow claimed, so it holds no cap slot and no harness.
  async function releaseCancelled(project: Json, workflowId: string) {
    const late = [...sessions.values()].find(({ record }) => record.workflowId === workflowId && record.status !== "ended");
    if (late) {
      // Set first: endSession awaits after it marks the record ended, and a late RUN_FINISHED in that gap would reopen it.
      late.released = true;
      try {
        await endSession(late, "start timed out");
      } catch (error: Json) {
        // A part-way failure still ends it: the cap counts it until its status is ended, and its harness must stop.
        log(`could not end ${late.record.address}: ${error.message}`);
        late.record.status = "ended";
        late.record.run = null;
        await late.live?.close().catch(() => {});
        late.live = null;
        try { save(late); } catch (saveError: Json) { log(`could not save ${late.record.address}: ${saveError.message}`); }
      }
      return;
    }
    const cfg = configs.get(project);
    for (const record of cfg?.enabled ? listOwned(cfg) : []) {
      if (record.workflowId === workflowId && record.status !== "ended") writeOwned(sessionCfg(project, record.harness, record.label), { ...record, status: "ended" });
    }
  }

  // Spawned children of a parent that are live or still opening.
  function liveChildren(parent: Json) {
    // A start counts once: as its pending workflow until its session claims, then as that live session.
    const live = [...sessions.values()].filter(({ record }) => record.parent === parent && record.spawn && record.status !== "ended");
    const claimed = new Set(live.map(({ record }) => record.workflowId));
    // A queued spawn holds its parent's slot while it waits for a harness slot.
    return live.length + [...(spawning.get(parent) ?? [])].filter((id) => !claimed.has(id)).length + startQueue.childrenOf(parent).length;
  }

  // The session workflow id a queued start opens with, so its spawn trace and its session share one id.
  const queuedSessionId = (queueId: string) => `session-${queueId.slice(`${START_QUEUE}-`.length)}`;

  // Queues a start at its limit: the entry takes its place before the workflow's first step, so no later start passes it.
  async function enqueueStart(request: Json, patternRun: Json, { harness, model, parent, waitsOn }: Json) {
    const queueId = `${START_QUEUE}-${randomUUID()}`;
    const input: QueuedInput = { request, harness, ...(model ? { model } : {}), ...(patternRun ? { patternRun } : {}), queuedAt: now() };
    startQueue.expect(queueId, input);
    if (parent) traceSpawn("Queue", parent, queuedSessionId(queueId));
    try {
      await durable.startWorkflowOnce(START_QUEUE, queueId, input);
    } catch (error: Json) {
      startQueue.drop(queueId);
      if (parent) traceSpawn("Unqueue", parent, queuedSessionId(queueId));
      throw error;
    }
    const limits = concurrencyLimits(env).starts;
    const position = startQueue.list().findIndex((entry) => entry.id === queueId) + 1;
    return {
      status: "queued", queueId, harness, ...(model ? { model } : {}), waitingOn: waitsOn, position,
      detail: `${waitsOn.map((key: string) => `${key} is at its limit of ${limits[key]}`).join("; ")}; this start waits in the queue (place ${position}) and starts when a session ends`,
    };
  }

  // The queued workflow's wait step. A pattern role whose run settled while it waited is skipped, not started.
  async function waitTurn(queueId: string, input: QueuedInput, signal: AbortSignal) {
    try {
      await startQueue.wait(queueId, input, signal);
    } catch (error) {
      const parent = input.request?.spawn === true ? input.request.parent : null;
      if (parent && !stopped) traceSpawn("Unqueue", parent, queuedSessionId(queueId));
      throw error;
    }
    const { project } = input.request ?? {};
    if (input.patternRun && configs.has(project)) {
      let status = "missing";
      try { status = runStatus(patternConfig(project), input.patternRun).status; } catch { /* a missing run is settled */ }
      if (status !== "running" && status !== "suspended") {
        startQueue.drop(queueId);
        return { skip: `run ${input.patternRun} is ${status}` };
      }
    }
    return {};
  }

  // The queued workflow's start step: the start it waited for, past the gap and the limit it already passed.
  async function startQueued(queueId: string, input: QueuedInput) {
    try {
      return await start(input.request, input.patternRun, undefined, queueId);
    } catch (error: Json) {
      return { status: "failed", detail: error.message, ...(typeof error.status === "number" ? { code: error.status } : {}) };
    } finally {
      startQueue.drop(queueId);
    }
  }

  durable.register(START_QUEUE, startQueueWorkflow({ wait: waitTurn, start: startQueued }));

  /** A pattern role's start: a queued one is awaited here, so the role gets its session when the slot frees. */
  async function startAndWait(options: Json, patternRun?: Json) {
    const reply: Json = await start(options, patternRun);
    if (reply?.status !== "queued") return reply;
    const out: Json = await durable.result(reply.queueId);
    if (out?.status === "started") return out;
    throw Object.assign(new Error(out?.detail ?? `queued start ${reply.queueId} ended without a session`), { status: out?.code ?? 502 });
  }

  /** The waiting starts, oldest first. */
  function queuedStarts() {
    return { starts: startQueue.list() };
  }

  /** Cancels a waiting start; one already opening finishes. */
  async function cancelQueued(queueId: string) {
    const entry = startQueue.list().find((item) => item.id === queueId);
    if (!entry) fail(404, "No waiting start with that id");
    if (entry.state !== "waiting") fail(409, "That start already has its slot and is opening");
    await durable.cancel(queueId);
    startQueue.drop(queueId);
    return { status: "cancelled", queueId };
  }

  async function continueBuilder({ project, taskId, harness }: Json) {
    if (!configs.has(project)) fail(400, "Unknown project");
    if (isProjectPaused(configs.get(project))) fail(409, PROJECT_PAUSED);
    if (typeof taskId !== "string" || !taskId) fail(400, "Invalid task id");
    const task = openTasks(project, env).list().find(task => task.id === taskId);
    const previous = task && stoppedBuilder(project, task, env);
    if (!previous) fail(409, "No stopped builder with a recoverable worktree");
    const address = task.owner || previous.address;
    const previousHarness = address?.split("#")[0] || previous.harness;
    if (harness === previousHarness) fail(400, "Choose a different harness");
    const key = previous.worktree;
    if (continuing.has(key) || [...sessions.values()].some(({ record }) => record.status !== "ended" && (record.cwd === key || record.address === address))) {
      fail(409, "A replacement is already starting or using this worktree");
    }
    let originalBrief = "";
    try { originalBrief = readFileSync(builderPaths(previous.id, env).brief, "utf8").split("\n## Builder sandbox\n")[0]; } catch { /* Older records may lack a brief. */ }
    const prompt = [
      `Continue task #${task.id} on branch ${previous.branch}. Inspect git status and preserve existing changes.`,
      `Previous session: ${address || previous.unit}`,
      `Latest recorded oncebitten result: ${previous.oncebitten == null ? "unavailable" : "exit " + previous.oncebitten} ${previous.checkText || ""}`,
      `Task: ${task.title}`,
      task.detail,
      task.question?.answer && `Operator decision: ${task.question.text} → ${task.question.answer.text}`,
      `Read the full task history with temmo task show ${task.id}. Verify your changes and update the task when finished.`,
      originalBrief,
      ...task.progress.slice(-5).map((entry: Json) => entry.text),
    ].filter(Boolean).join("\n").slice(0, 4000);
    continuing.add(key);
    try {
      return await start({ project, taskId, harness, prompt, place: "folder" }, undefined, { worktree: key });
    } finally {
      continuing.delete(key);
    }
  }

  const patternReplies = new Map();
  const replyToPattern = (request: Json, outcome: Json) => patternReplies.get(request)?.(outcome);
  const legacyPatternId = (project: Json, id: Json) => `pattern:${project}:${id}`;
  const patternConfig = (project: Json) => {
    const cfg = configs.get(project);
    if (!cfg) fail(400, "Unknown project");
    return { ...cfg, peer: "operator", session: "" };
  };

  /**
   * Moves the session's live role to the next model of its fallback chain. Returns true when the session no longer holds the
   * role (replaced, or the run failed with the chain spent), so its loop closes it. A run that fails ends its workflow too.
   */
  async function failoverMember(s: Json, reason: string) {
    const { project, patternRun, address } = s.record;
    try {
      const cfg = patternConfig(project);
      const result = await failoverRole(cfg, patternRun, address, reason, { env, start: (_cfg: Json, { patternRun: run, ...options }: Json) => startAndWait({ ...options, project }, run) });
      if (result.status === "ignored") return false;
      log(`pattern ${patternRun}: ${address} ${result.status === "replaced" ? `replaced by ${result.session} (${result.label})` : `failed: ${result.detail}`}`);
      if (result.status === "replaced") s.replacedBy = result.session;
      else void endPatternWorkflow(project, patternRun);
      return true;
    } catch (error: Json) {
      log(`pattern ${patternRun}: failover of ${address} failed: ${error.message}`);
      return false;
    }
  }

  /**
   * After a pattern role's turn (inside run.wait, so a replay answers from the record): a handoff clears the nudge count;
   * a successful turn with none, unless it answered a message, sets done.nudge to the next nudge text, or, with the
   * nudges spent, fails the role over (the run fails when its chain is spent).
   */
  async function nudgeMember(s: Json, done: Json, turn: Json) {
    if (done.handoff) {
      if (s.record.patternNudge) { delete s.record.patternNudge; save(s); }
      return;
    }
    if (done.outcome !== "success" || done.restart || turn.messageIds?.length) return;
    // A role waiting on the operator is neither nudged nor counted; the answer's turn counts as usual.
    if (waitsOnOperator(s)) return;
    let run;
    try { run = runStatus(patternConfig(s.record.project), s.record.patternRun); } catch { return; }
    const plan = nudgePlan(run, s.record.address, s.record.patternNudge, patternNudges(env));
    if (plan.action === "nudge") {
      s.record.patternNudge = plan.state;
      save(s);
      done.nudge = plan.text;
      log(`pattern ${run.id}: nudged ${s.record.address} (${plan.state.count})`);
    } else if (plan.action === "exhausted") {
      delete s.record.patternNudge;
      save(s);
      if (await failoverMember(s, plan.reason)) done.replaced = true;
    }
  }

  // An unanswered ask_question, an open approval card, or a task question this session put to the operator.
  function waitsOnOperator(s: Json): boolean {
    if (s.record.approvals?.length || openQuestions(s.cfg).length) return true;
    try {
      return openTasks(s.record.project, env).list().some((task: Json) => needsDecision(task) && task.question?.by === s.record.address);
    } catch {
      return false;
    }
  }

  // A run settled outside its workflow (failover with the chain spent, or the stall reaper): cancel the workflow and close its roles.
  async function endPatternWorkflow(project: Json, runId: string) {
    await durable.cancel(patternWorkflowId(runId)).catch((error: Json) => log(`could not cancel pattern ${runId}: ${error.message}`));
    await releasePatternSessions(project, runId);
  }

  /**
   * One pass over the running runs: a live role whose session is gone fails over after the offline limit; a role idle past the
   * idle limit, or gone that long, settles the run as failed. Returns what it did, for the log and tests.
   */
  async function reapPatternRuns() {
    const limits = stallLimits(env);
    const activity = (address: string) => sessions.get(address)?.lastActivityAt;
    const acted: Json[] = [];
    for (const cfg of configs.values()) {
      if (!cfg.enabled) continue;
      const owned = new Map(listOwned(cfg).map((record: Json) => [record.address, record]));
      for (const run of listRuns(cfg)) {
        if (run.status !== "running" || !run.runner) continue;
        const parent = endedParent(cfg.project, run);
        const stale = parent ? [] : staleRoles(run, owned, { now: now(), activity, ...limits });
        const fail = stale.find((item) => item.action === "fail");
        const reason = parent ?? (fail ? `role ${fail.role} ${STALE_WORDS[fail.state]} since ${new Date(fail.since).toISOString()} (${fail.address})` : null);
        if (reason) {
          await settleRun(patternConfig(cfg.project), run.id, reason);
          await endPatternWorkflow(cfg.project, run.id);
          log(`pattern ${run.id}: settled as failed: ${reason}`);
          acted.push({ project: cfg.project, run: run.id, action: "fail", reason });
          continue;
        }
        for (const reported of await reportCalls(cfg.project, run)) acted.push(reported);
        for (const item of stale.filter((entry) => entry.action === "failover")) {
          const result = await failoverRole(patternConfig(cfg.project), run.id, item.address, `session gone since ${new Date(item.since).toISOString()}`, {
            env, start: (_cfg: Json, { patternRun: id, ...options }: Json) => startAndWait({ ...options, project: cfg.project }, id),
          }).catch((error: Json) => ({ status: "failed", detail: error.message }));
          if (result.status === "failed") await endPatternWorkflow(cfg.project, run.id);
          log(`pattern ${run.id}: ${item.address} ${result.status}${"detail" in result ? `: ${result.detail}` : ""}`);
          acted.push({ project: cfg.project, run: run.id, action: "failover", address: item.address, result });
          if (result.status === "failed") break;
        }
      }
    }
    return acted;
  }

  /**
   * One pass over running pattern runs: a run whose team/<id> PR has failing checks wakes its live role with the failure,
   * at most patternCheckWakes times per PR head SHA. Returns the wakes, for the log and tests.
   */
  async function wakeOnFailedChecks() {
    const max = patternCheckWakes(env);
    const woke: Json[] = [];
    if (max <= 0) return woke;
    for (const cfg of configs.values()) {
      if (!cfg.enabled) continue;
      const runs = listRuns(cfg).filter((run: Json) => run.status === "running" && run.runner);
      if (!runs.length) continue;
      let root: string, prs: Json[];
      try {
        root = projectRoot(cfg.project, env);
        prs = await teamPrs(landRun, root);
      } catch (error: Json) {
        log(`pattern check wakes for ${cfg.project}: ${error.message}`);
        continue;
      }
      for (const run of runs) {
        const pr = prs.find((item: Json) => item.headRefName === `team/${run.id}`);
        const plan = pr ? checkWakePlan(run, pr, (address) => sessions.get(address)?.record.patternCheckWake, max) : { action: "none" as const };
        if (plan.action !== "wake") continue;
        const s = sessions.get(plan.address);
        if (!s || s.record.status === "ended") continue;
        const text = checkWakeText(run, plan.role, pr, await describeFailures(plan.failing, landRun, root), plan.state, max, MAX_BODY_CHARS);
        try {
          await send(plan.address, { text, dedupe: `checks:${run.id}:${plan.state.sha}:${plan.state.count}` });
        } catch (error: Json) {
          log(`pattern ${run.id}: could not wake ${plan.address} on failing checks: ${error.message}`);
          continue;
        }
        s.record.patternCheckWake = plan.state;
        save(s);
        log(`pattern ${run.id}: woke ${plan.address} on failing checks of #${pr.number} (${plan.state.count})`);
        woke.push({ project: cfg.project, run: run.id, address: plan.address, pr: pr.number, sha: plan.state.sha, count: plan.state.count });
      }
    }
    return woke;
  }

  // A child run whose parent run is no longer running has no one to report to: why, or null while the parent runs.
  function endedParent(project: string, run: Json): string | null {
    const id = run.parent?.run;
    if (typeof id !== "string") return null;
    let status = "missing";
    try { status = runStatus(patternConfig(project), id).status; } catch { /* the parent's run file is gone */ }
    return status === "running" || status === "suspended" ? null : `parent run ${id} is ${status}`;
  }

  /**
   * The operator's cancel (temmo pattern cancel): settles the run as failed with the reason, cancels its workflow, closes
   * its sessions and cancels its running child runs. A run already settled (by hand, say) still loses its workflow and
   * sessions; its first error stays.
   */
  async function cancelPattern({ project, id, reason }: Json = {}): Promise<Json> {
    const cfg = patternConfig(project);
    if (typeof id !== "string" || !RUN_ID.test(id)) fail(400, "Invalid pattern run id");
    const text = typeof reason === "string" ? reason.trim().slice(0, NOTE_MAX) : "";
    if (!text) fail(400, "Give a reason for the cancel");
    try { runStatus(cfg, id); } catch { fail(404, "Unknown pattern run"); }
    return cancelRunTree(project, id, `operator: ${text}`, text);
  }

  async function cancelRunTree(project: string, id: string, reason: string, text: string): Promise<Json> {
    const cfg = patternConfig(project);
    const run = await settleRun(cfg, id, reason);
    const workflow = patternWorkflowId(id);
    const before = (await durable.status(workflow).catch(() => null))?.status ?? null;
    if (before === "PENDING" || before === "ENQUEUED") await durable.cancel(workflow).catch((error: Json) => log(`could not cancel pattern ${id}: ${error.message}`));
    const released = await releasePatternSessions(project, id) ?? 0;
    const children: Json[] = [];
    for (const child of listRuns(cfg)) {
      if (child.parent?.run !== id || (child.status !== "running" && child.status !== "suspended")) continue;
      children.push(await cancelRunTree(project, child.id, `parent run ${id} cancelled: ${text}`, text));
    }
    const after = (await durable.status(workflow).catch(() => null))?.status ?? null;
    log(`pattern ${id}: cancelled by the operator (${run.status}: ${run.error ?? ""}); workflow ${after ?? "none"}, ${released} session(s) closed`);
    return { id, status: run.status, error: run.error ?? null, workflow: after, released, children };
  }

  /** Advances each live call role whose child run ended, on "done" or "failed"; a parent with no matching handoff fails. */
  async function reportCalls(project: string, run: Json) {
    const acted: Json[] = [];
    const cfg = patternConfig(project);
    for (const { role, index } of run.live ?? []) {
      const address = run.instances?.[role]?.[index] || (index === 0 ? run.sessions?.[role] : "");
      if (!isCallAddress(address)) continue;
      let child;
      try { child = runStatus(cfg, address.slice(CALL_PREFIX.length)); } catch { child = { status: "failed", error: `child run ${address} is missing` }; }
      if (child.status !== "done" && child.status !== "failed") continue;
      const event = child.status === "done" ? "done" : "failed";
      const note = String(child.status === "failed" ? child.error ?? "failed" : child.handoffs?.at(-1)?.note ?? "").slice(0, 1000);
      try {
        await advancePattern({ project, id: run.id, event, note, caller: address });
        acted.push({ project, run: run.id, action: "call", address, event });
      } catch (error: Json) {
        // Another report advanced it first: the call no longer holds a live token.
        const latest = runStatus(cfg, run.id);
        const still = latest.status === "running" && (latest.live ?? []).some((token: Json) => token.role === role && token.index === index && (latest.instances?.[role]?.[index] || latest.sessions?.[role]) === address);
        if (!still) continue;
        const reason = `call role ${role} got "${event}" from ${address} and could not advance: ${error.message}`;
        await settleRun(cfg, run.id, reason);
        await endPatternWorkflow(project, run.id);
        acted.push({ project, run: run.id, action: "fail", reason });
      }
      log(`pattern ${run.id}: ${role} ${address} ${event}`);
    }
    return acted;
  }

  // A run that reached done or failed closes its role sessions, so a team's sandbox is synced back and released.
  async function releasePatternSessions(project: Json, runId: string) {
    let run;
    try { run = runStatus(patternConfig(project), runId); } catch { return null; }
    const open = sessionsOfRun(run).map((address) => sessions.get(address)).filter((s) => s && s.record.status !== "ended");
    await Promise.all(open.map((s) => close(s.record.address).catch((error: Json) => log(`could not close ${s.record.address} after run ${runId}: ${error.message}`))));
    return open.length;
  }

  async function patternWorkflow(wf: Json, input: Json) {
    const reply = await runPattern(wf, input);
    // Not a durable step (replay logs must keep their steps): a restart before the workflow finishes simply releases again.
    if (reply?.status === "done" || reply?.status === "failed") {
      await releasePatternSessions(input.project, input.initial?.id ?? runIdOfPatternWorkflow(wf.id));
    }
    return reply;
  }

  async function runPattern(wf: Json, input: Json) {
    const { project } = input;
    const cfg = patternConfig(project);
    const launch = async (_cfg: Json, { patternRun, ...options }: Json) => {
      if (options.call) return startCall(project, patternRun, options);
      for (;;) {
        wf.signal.throwIfAborted();
        try {
          return await startAndWait({ ...options, project }, patternRun);
        } catch (error: Json) {
          if (error.status !== 429) throw error;
          await wf.pause(Math.max(1, startGapMs - (now() - lastStartAt)));
        }
      }
    };
    const notify = (address: string, text: Json) => send(address, { text });
    if (input.initial) {
      const { initial } = input;
      // Persisted step names and their order must match the old log during replay.
      let reply = await wf.step("pattern.entry", async () => {
        const started = await launchPatternRun(cfg, initial, env, launch);
        wf.signal.throwIfAborted();
        return started;
      }, { onCut: () => cutPatternRun(cfg, initial, "start") });
      replyToPattern(input.request, { reply });
      while (reply.status === "running" || reply.status === "suspended") {
        const { request, event, options } = await wf.recv("advance");
        const outcome = await wf.step("pattern.advance", async () => {
          try {
            const advanced = await applyPatternAdvance(cfg, initial.id, event, { ...options, env, now, start: launch, notify });
            wf.signal.throwIfAborted();
            return { reply: advanced };
          } catch (error: Json) {
            wf.signal.throwIfAborted();
            return { error: error.message };
          }
        }, { onCut: () => ({ reply: cutPatternRun(cfg, initial, "advance") }) });
        replyToPattern(request, outcome);
        if (outcome.reply) reply = outcome.reply;
      }
      return reply;
    }
    const visible = (advanced: Json) => {
      const reply = { ...advanced };
      delete reply.targets;
      delete reply.arrival;
      return reply;
    };
    return runPatternWorkflow(wf, input, {
      enterEntry: (_input, runId) => launchPatternRun(cfg, seedPatternRun(input, runId, now), env, launch),
      leave: async (runId, message) => {
        try {
          const advanced = await applyPatternAdvance(cfg, runId, message.event, {
            ...message.options, env, now, start: launch, notify, launchNext: false,
          });
          const targets = advanced.targets ?? [];
          return { reply: visible(advanced), launch: advanced.status === "running" && targets.length > 0, targets, arrival: advanced.arrival };
        } catch (error: Json) {
          if (wf.signal.aborted) throw error;
          return { error: error.message, launch: false };
        }
      },
      enterNext: async (runId, left) => {
        const activated = await activatePatternTargets(cfg, runId, left.targets, left.arrival, { env, start: launch, notify });
        return { reply: { ...left.reply, ...activated, handoff: left.reply?.handoff } };
      },
      cutEntry: (_input, runId) => cutPatternEntry(cfg, runId),
      cutLeave: (runId) => cutPatternLeave(cfg, runId),
      cutEnter: (runId, left) => cutPatternEnter(cfg, runId, left.targets),
      reply: replyToPattern,
    });
  }

  durable.register("pattern", patternWorkflow);

  async function waitForPattern(id: Json, submit: Json) {
    const request = randomUUID();
    const response = new Promise((resolve) => patternReplies.set(request, resolve));
    try {
      // A rejecting submit (a DBOS start guard, say) answers this request through the race; left
      // unhandled it would crash the runner instead. On success the branch never settles.
      // submit must run synchronously here: the result branch below reads the workflow it starts.
      let started;
      try { started = Promise.resolve(submit(request)); } catch (error: Json) { started = Promise.reject(error); }
      const outcome = await Promise.race([
        response,
        started.then(() => new Promise(() => {}), (error) => ({ error: `pattern submit failed: ${error.message}` })),
        durable.result(id).then((reply: Json) => ({ error: reply ? `run ${reply.id} is ${reply.status}` : "Pattern runner stopped" })),
      ]);
      if (outcome.error) fail(409, outcome.error);
      return outcome.reply;
    } finally {
      patternReplies.delete(request);
    }
  }

  /** A call role's start: the child run of its pattern, recorded with its parent. Its address is run:<child id>. */
  async function startCall(project: string, parentRun: string, { call, task, role, index }: Json) {
    try {
      const reply: Json = await startPattern({ project, name: call, task }, { parent: { run: parentRun, role, index } });
      if (reply?.status !== "running" || typeof reply.id !== "string") return { status: "failed", detail: reply?.detail ?? `${call} run ${reply?.id ?? ""} is ${reply?.status ?? "missing"}` };
      // The reaper reports the child's end within a minute; this reports it at once while the runner stays up.
      void durable.result(patternWorkflowId(reply.id)).then(async () => {
        const parent = runStatus(patternConfig(project), parentRun);
        if (parent.status === "running") await reportCalls(project, parent);
      }).catch((error: Json) => log(`pattern ${parentRun}: call report failed: ${error.message}`));
      return { status: "started", session: CALL_PREFIX + reply.id, detail: `started ${call} run ${reply.id}` };
    } catch (error: Json) {
      return { status: "failed", detail: error.message };
    }
  }

  async function startPattern({ project, name, task }: Json = {}, { parent }: Json = {}) {
    const cfg = patternConfig(project);
    if (isProjectPaused(cfg)) fail(409, PROJECT_PAUSED);
    // concurrency.teamRuns caps top-level runs; a child run started by a call role belongs to its parent's run.
    const { teamRuns } = concurrencyLimits(env);
    if (!parent && teamRuns !== null) {
      const unsettled = listRuns(cfg).filter((run: Json) => !run.parent && (run.status === "running" || run.status === "suspended")).length;
      if (unsettled >= teamRuns) fail(429, `${unsettled} team runs are unsettled in ${project}, the concurrency.teamRuns limit of ${teamRuns}`);
    }
    let initial: Json;
    try {
      const pattern = lanesFor(getPattern(cfg, name, env), env);
      if (!pattern.file && pattern.source !== "built-in") throw new Error("A team.dot pattern is required");
      initial = { ...(await preparePatternRun(cfg, pattern, task, env, { now, openshell: true })), runner: true, ...(parent ? { parent } : {}) };
      for (const { harness, pattern: call } of initial.definition.roles) {
        if (call) continue;
        checkOpenShellLaunch(harness, "openshell");
        // OpenCode and openshellTeams:false adapters run in per-project sandboxes (opencode-sandbox.ts, cli-sandbox.ts), not the team sandbox.
        if (harness === "opencode" || adapterOf(harness).capabilities.openshellTeams === false || !adapterOf(harness).capabilities.places?.includes("openshell")) throw new Error(harness + " does not support OpenShell team roles");
      }
    } catch (error: Json) {
      fail(400, error.message);
    }
    // A child run started by a call role skips the operator's start gap; its parent was gated.
    if (!parent && now() - lastStartAt < startGapMs) fail(429, "Wait 10 seconds between starts");
    if (!parent) lastStartAt = now();
    const id = patternWorkflowId(initial.id);
    return waitForPattern(id, (request: Json) => durable.startWorkflow("pattern", id, {
      name: initial.definition.name, task: initial.task, definition: initial.definition, project, request, ...(parent ? { parent } : {}),
    }));
  }

  async function advancePattern({ project, id, event, note, caller, override, confirmation, by }: Json = {}) {
    const cfg = patternConfig(project);
    if (typeof id !== "string" || !RUN_ID.test(id)) fail(400, "Invalid pattern run id");
    let run;
    try {
      run = runStatus(cfg, id);
    } catch {
      fail(404, "Unknown runner pattern");
    }
    const currentWorkflow = patternWorkflowId(id);
    const workflow = (await durable.status(currentWorkflow)) ? currentWorkflow : legacyPatternId(project, id);
    const status = await durable.status(workflow);
    if (!status) fail(404, "Unknown runner pattern");
    if (status.status !== "PENDING") fail(409, `run ${id} is ${run.status}`);
    if (!(override === true && typeof confirmation === "string" && RUN_ID.test(confirmation))
        && (typeof event !== "string" || !event.trim() || event.trim().length > DOT_EVENT_MAX)) fail(400, "Invalid pattern event");
    const options = {
      note: typeof note === "string" ? note.trim().slice(0, NOTE_MAX) : "",
      caller: typeof caller === "string" ? caller : "",
      override: override === true,
      confirmation: typeof confirmation === "string" ? confirmation : "",
      by: typeof by === "string" ? by.slice(0, 80) : "operator",
    };
    return waitForPattern(workflow, (request: Json) => durable.send(workflow, "advance", { request, event, options }));
  }

  /** Queues input as a durable message, or steers the running run when asked and supported. */
  async function send(address: string, { text, steer = false, fyi = false, messageIds = [], dedupe = null, wake = null }: Json = {}) {
    const s = find(address);
    if (typeof text !== "string" || !text.trim() || text.length > MAX_BODY_CHARS) fail(400, `Enter 1–${MAX_BODY_CHARS} characters`);
    if (s.record.status === "ended") fail(409, "The owned session has ended");
    // A wake reads only its own bus messages and closes after its run: input queued for it would be lost.
    if (s.woken) fail(409, "The session is answering a woken direct message and closes after it; send a direct message");
    if (s.closing) fail(409, "The owned session is closing");
    if (steer && !s.record.down && s.record.status === "running" && adapterOf(s.record.harness).capabilities.steer) {
      const handle = await liveHandle(s);
      if (handle.steer) {
        await handle.steer({ text, messageIds });
        publishReceipts(s.cfg, messageIds);
        return { status: "steered" };
      }
    }
    const fresh = await durable.send(s.workflowId, "input", { text, messageIds, ...(wake ? { wake } : {}), ...(fyi ? { fyi: true } : {}) }, { dedupe });
    if (!fresh) return { status: "duplicate" };
    // Queued behind the restart, never silently: the caller offers it.
    if (s.record.down) return { status: "offline", detail: s.record.down.reason, restart: true };
    return { status: s.record.status === "running" || fyi ? "queued" : "sent" };
  }

  /** Restarts a harness marked offline: closes its handle, cuts a silent run, and lets queued input resume a fresh handle. */
  async function restart(address: string) {
    const s = find(address);
    if (s.record.status === "ended") fail(409, "The owned session has ended");
    if (!s.record.down) return { status: "online" };
    const live = s.live;
    s.live = null;
    delete s.record.down;
    save(s);
    await live?.close().catch((error: Json) => log(`${s.record.harness}: could not close ${address}: ${error.message}`));
    const runId = s.record.run?.id;
    if (runId) {
      await cutRun(s, runId, "restarted by the operator");
      s.finished.set(runId, { outcome: "cancelled", cut: true });
    }
    s.wake();
    s.onRestart?.();
    s.onRestart = undefined;
    return { status: "restarted" };
  }

  async function interrupt(address: string) {
    const s = find(address);
    if (s.record.status !== "running") return { status: "idle" };
    await (await liveHandle(s)).interrupt();
    return { status: "interrupting" };
  }

  /**
   * Compacts an owned session's context through its harness, in place: Claude runs /compact on the live query, Codex
   * thread/compact/start, OpenCode session.compact. Resolves {status, detail, before?, after?}; a harness with no
   * outside trigger (Cursor) reports unsupported so the UI keeps its request-and-retry path.
   */
  async function compact(address: string) {
    const s = find(address);
    if (s.record.status === "ended") fail(409, "The owned session has ended");
    if (s.record.status === "running") fail(409, "The session is mid-turn; compact it once the turn ends");
    const handle = await liveHandle(s);
    if (s.switchingModel) fail(409, "Wait for the model switch to finish");
    if (!handle.compact) return { status: "unsupported", detail: `${s.record.harness} has no outside compaction trigger` };
    // Compaction usage is recorded on its own, since a compaction runs outside any turn.
    let counts;
    s.compacting = true;
    try { counts = await handle.compact(); } finally { s.compacting = false; recordTurnUsage(s); }
    const span = Number.isFinite(counts?.before) && Number.isFinite(counts?.after) ? `${counts.before} → ${counts.after} tokens.` : "";
    return { status: "succeeded", detail: `Compacted the session in place. ${span}`.trim(), ...(counts?.before !== undefined ? { before: counts.before } : {}), ...(counts?.after !== undefined ? { after: counts.after } : {}) };
  }

  async function setModel(address: string, model: Json) {
    const s = find(address);
    const r = s.record;
    const name = r.harness;
    if (r.status !== "idle" || s.switchingModel) fail(409, `The ${name} session must be idle to switch models`);
    if (!modelShape(r.harness, model)) fail(400, `Select a valid ${name} model`);
    const fields = modelFields({ from: r.model || "default", to: model });
    if (!fields) fail(400, `Select a valid ${name} model`);
    if (fields.to === r.model) return { status: "Model already selected", model: r.model };
    s.switchingModel = (async () => {
      const handle = await liveHandle(s);
      if (r.status !== "idle") fail(409, `The ${name} session must be idle to switch models`);
      // Claude, Cursor and pi handles switch models; Codex sets one per turn and OpenCode switches through its service.
      if (!handle.setModel) fail(409, `A runner-owned ${name} session cannot switch models`);
      await handle.setModel(fields.to);
      r.model = fields.to;
      save(s);
      void enqueuePublish(s, () => publishEvent(s.cfg, r.harness, {
        type: EventType.STEP_FINISHED, stepName: "model", metadata: { temmo: { modelSwitch: fields } },
      }));
      return { status: "Model switched", model: r.model, detail: r.model };
    })().finally(() => { s.switchingModel = null; });
    return s.switchingModel;
  }

  /** Refuses a mode the harness, its adapter, the place or the host does not allow; start() and setMode share it. */
  function checkMode(harness: string, mode: Json, place: Json) {
    if (!PERMISSION_MODES.includes(mode) || !adapterOf(harness).capabilities.permissionModes.includes(mode)) fail(400, `${harness} does not support permission mode ${mode}`);
    const permission = permissionSettings(harness, mode, place);
    if (permission.error) fail(400, permission.error);
    if (mode === "full-access" && !hostFullAccessAllowed(place, env)) fail(400, `full-access runs only in openshell; set ${ALLOW_HOST_AGENT_ENV}=1 on the runner to allow it on the host`);
  }

  /** Changes an owned session's permission mode; reached only through the control socket, never through the bus or MCP. */
  async function setMode(address: string, mode: Json) {
    const named = PERMISSION_MODES.includes(mode) ? mode : runnerModeOfClaude(mode) ?? mode;
    const s = find(address);
    const r = s.record;
    if (r.status === "ended") fail(409, "The owned session has ended");
    if (r.place === "openshell" && named !== OPENSHELL_PERMISSION) fail(400, "An OpenShell session always runs with full access");
    checkMode(r.harness, named, r.place);
    // A session that is not live keeps the mode for its next wake; resuming it here would wake an archived thread.
    const handle = s.live ?? (s.resuming ? await s.resuming : null);
    if (handle) {
      if (!handle.setPermissionMode) fail(409, `${r.harness} cannot change its permission mode while open`);
      await handle.setPermissionMode(named).catch((error: Error) => fail(409, `${r.harness} refused permission mode ${named}: ${error.message}`));
    }
    const was = r.permissionMode;
    r.permissionMode = named;
    // A stored /permission value would win over this mode at the next wake.
    delete r.claudePermission;
    save(s);
    await enqueuePublish(s, () => publishEvent(s.cfg, r.harness, { type: EventType.CUSTOM, name: NOTICE, value: `permission mode ${was} → ${named}` }));
    return { status: "changed", permissionMode: named };
  }

  /** Answers an approval card: decision allow|deny (allow with scope "session" for the rest of the session), or answers for a choice. */
  async function respond(address: string, id: Json, { decision, answers, scope }: Json = {}) {
    const s = find(address);
    const card = s.pending.get(id);
    if (!card) fail(404, "Unknown or closed approval");
    if (!s.live) {
      closeApproval(s, id, "cancelled");
      fail(409, "The run that asked was cut; the approval is closed");
    }
    const value = answers ? { behavior: "allow", answers } : decision === "allow" ? { behavior: "allow", ...(scope === "session" ? { scope } : {}) } : decision === "deny" ? { behavior: "deny" } : null;
    if (!value) fail(400, "Decision must be allow or deny");
    // Closed first: the harness may finish the run before respond() resolves.
    closeApproval(s, id, answers ? "answered" : value.behavior === "allow" ? "allowed" : "denied");
    await s.live.respond(card.interruptId, value);
    return { status: "answered" };
  }

  function watchBuilderFailure(workflowId: string, run: Json) {
    void run.catch(async () => {
      const failed = [...sessions.values()].find(({ record }) => record.workflowId === workflowId && record.builder);
      if (failed) await reconcileFailedBuilder(failed.record);
    });
  }

  async function reconcileFailedBuilder(record: Json) {
    if (!record.builder || record.status === "ended") return;
    const workflow = await durable.status(record.workflowId);
    if (workflow?.status !== "ERROR") return;
    const reason = workflow.error || "Builder workflow failed";
    try {
      markOwnedBuilderFailed(record.project, record.builder, record.address, reason, env);
      const session = sessions.get(record.address);
      if (session) await endSession(session, reason);
      else {
        const cfg = sessionCfg(record.project, record.harness, record.label);
        writeOwned(cfg, { ...record, status: "ended", run: null, approvals: [] });
        await recordSession(cfg, { id: record.nativeId, cwd: record.cwd, harness: record.harness, event: "ended" })
          .catch((error: Json) => log(`could not record ${record.address} ended: ${error.message}`));
      }
    } catch (error: Json) {
      log(`failed to reconcile builder ${record.builder}: ${error.message}`);
    }
  }

  /** Interrupts a running run, then ends the workflow; resolves once the session ended or CLOSE_WAIT_MS passed. */
  // close_agent: a parent closes one of its own spawned children, freeing a slot under SPAWN_MAX_CHILDREN.
  async function closeChild(address: string, parent: Json) {
    const s = find(address);
    if (!s.record.spawn || typeof parent !== "string" || s.record.parent !== parent) fail(403, `${address} is not a spawned child of ${parent}`);
    return close(address);
  }

  async function close(address: string) {
    const s = find(address);
    await reconcileFailedBuilder(s.record);
    if (s.record.status === "ended") return { status: "ended" };
    if (s.record.status === "running") await s.live?.interrupt().catch(() => {});
    // Running with no run (its run events were dropped, or a restart cut it before RUN_STARTED): no run will finish, so
    // the turn's wait ends now instead of holding the close until CLOSE_WAIT_MS, forever on every retry.
    if (s.record.status === "running" && !s.record.run) {
      s.closedWithoutRun = true;
      s.wake();
    }
    // A wake closes itself after its run, so only the session workflow takes the close input.
    if (!s.woken) {
      s.closing = true;
      await durable.send(s.workflowId, "input", { close: true }).catch(() => {});
    }
    const timer = new AbortController();
    await Promise.race([durable.result(s.workflowId).catch(() => {}), delay(CLOSE_WAIT_MS, null, { signal: timer.signal }).catch(() => {})]);
    timer.abort();
    await reconcileFailedBuilder(s.record);
    // The workflow already ended (or never recovered) and left the record open: nothing else will end it.
    if (s.record.status !== "ended" && !(await workflowOpen(s.workflowId))) await endSession(s, "closed by the operator");
    return { status: s.record.status === "ended" ? "ended" : "closing" };
  }

  // A workflow that can still run: pending (running included) or queued; a missing, finished or cancelled one cannot.
  const workflowOpen = async (id: Json) => Boolean(id) && ["PENDING", "ENQUEUED"].includes((await durable.status(id).catch(() => null))?.status);

  /**
   * After recovery: a record still running with no run has no turn to finish it (a restart cut the send before
   * RUN_STARTED, or the run events were dropped). It goes idle while its workflow is pending, else it ends; without this
   * the UI shows it working, close waits on it and the spawn stall alarm keeps paging its parent.
   */
  async function reconcileGhostRuns() {
    for (const cfg of configs.values()) {
      for (const stored of listOwned(cfg)) {
        const s = sessions.get(String(stored.address));
        const own = s && s.workflowId === stored.workflowId ? s : null;
        const record: Json = own ? own.record : stored;
        if (record.status !== "running" || record.run || record.builder) continue;
        // A recovered turn that is resuming its harness or already sent holds a handle; its own run events settle it.
        if (own && (own.live || own.resuming)) continue;
        const reason = "runner restarted with no run in flight";
        try {
          const gone = !(await workflowOpen(record.workflowId));
          if (own) await (gone ? endSession(own, reason) : cutRun(own, null, reason));
          else {
            const scfg = sessionCfg(record.project, record.harness, record.label);
            writeOwned(scfg, { ...record, status: gone ? "ended" : "idle", run: null, ...(gone ? { approvals: [] } : {}) });
            if (gone) {
              await recordSession(scfg, { id: record.nativeId, cwd: record.cwd, harness: record.harness, event: "ended" })
                .catch((error: Json) => log(`could not record ${record.address} ended: ${error.message}`));
              await publishEnded(scfg, record.harness, reason).catch(() => {});
            }
          }
          log(`${record.address}: running with no run after a restart; now ${gone ? "ended" : "idle"}`);
        } catch (error: Json) {
          log(`failed to reconcile ${record.address}: ${error.message}`);
        }
      }
    }
  }

  /** Re-runs PENDING session workflows from the durable log (restart rules), then watches the bus. */
  async function boot() {
    // Scheduled ticks recover too, but only session workflows hold the boot until they claim.
    const isSession = async (id: Json) => (await durable.status(id))?.name === "session";
    // Before recovery, so a recovered wake workflow knows which sessions are managed.
    for (const cfg of configs.values()) {
      for (const record of listOwned(cfg)) {
        if (!record.workflowId || managedByWorkflow.has(record.workflowId)) continue;
        const workflow = await durable.status(record.workflowId).catch(() => null);
        if (workflow?.name === "session") managedByWorkflow.set(record.workflowId, workflow.input?.managed === true);
        if (workflow?.name === WAKE && workflow.input?.adopt) managedByWorkflow.set(record.workflowId, workflow.input.adopt.managed === true);
      }
    }
    const pending = await durable.pending();
    const sessionIds = [];
    for (const id of pending) if (await isSession(id)) sessionIds.push(id);
    for (const r of await durable.listNamed(DELIVERY, 100)) deliveryIds.add(r.id); // the pump's fresh filter survives restarts for the recent window
    const claimed = sessionIds.map((id) => claims.take(id));
    // Waiting starts keep their places: each is expected before recovery re-runs its wait step. One whose wait finished
    // was opening when the runner stopped; its start step answers the cut, so it takes no place.
    for (const row of await durable.listNamed(START_QUEUE, 1000)) {
      if (row.status !== "PENDING") continue;
      const steps = await durable.steps(row.id).catch(() => []);
      if (steps.some((step: Json) => step.name === "queue.wait" && step.status === "done")) continue;
      startQueue.expect(row.id, row.input as QueuedInput);
    }
    const ids = await durable.recover();
    for (const id of sessionIds) watchBuilderFailure(id, durable.result(id));
    const waits = sessionIds.map((id, i) => Promise.race([claimed[i], durable.result(id).catch(() => {})]));
    const timer = new AbortController();
    await Promise.race([Promise.all(waits), delay(START_TIMEOUT_MS, null, { signal: timer.signal }).catch(() => {})]);
    timer.abort();
    for (const id of sessionIds) claims.drop(id);
    // A deploy restarts this process. Sandboxes kept from the previous run get the policy this build writes, idle or not.
    await reapplyPolicies();
    if (watch) await sweepSandboxes().catch((error: Json) => log(`sandbox sweep failed: ${error.message}`));
    for (const cfg of configs.values()) {
      for (const record of listOwned(cfg)) await reconcileFailedBuilder(record);
    }
    await reconcileGhostRuns();
    startQueue.open();
    // Most slots free through endSession and start(); this pass also catches an edited limit and any other way a session ends.
    queueTimer = setInterval(() => startQueue.pump(), QUEUE_PUMP_MS);
    queueTimer.unref();
    if (watch) for (const cfg of configs.values()) void watchProject(cfg);
    if (watch && pumpMs > 0) {
      pumpTimer = setInterval(() => pumpDeliveries().catch((error: Json) => log(`delivery pump failed: ${error.message}`)), pumpMs);
      pumpTimer.unref();
    }
    if (watch && reapMs > 0) {
      reapTimer = setInterval(() => {
        reapPatternRuns().catch((error: Json) => log(`pattern reaper failed: ${error.message}`));
        wakeOnFailedChecks().catch((error: Json) => log(`pattern check wakes failed: ${error.message}`));
      }, reapMs);
      reapTimer.unref();
    }
    if (watch && sweepMs > 0) {
      sweepTimer = setInterval(() => sweepSandboxes().catch((error: Json) => log(`sandbox sweep failed: ${error.message}`)), sweepMs);
      sweepTimer.unref();
    }
    const recovered = [];
    for (const id of ids) if (await isSession(id)) recovered.push(id);
    return recovered;
  }

  /**
   * Removes the temmo sandboxes no live builder or project session owns. A project is live while it has a session
   * that has not ended, so a sandbox of a running session is never removed.
   */
  async function sweepSandboxes() {
    const live = {
      builder: liveBuilders(env),
      project: (project: string) => {
        const cfg = configs.get(project);
        if (!cfg) return false;
        return listOwned(cfg).some((record) => (record as Json).status !== "ended") || sessionsLive(sessionRecords(cfg));
      },
    };
    return sweepOrphanSandboxes({ openshell: env.TEMMO_OPENSHELL_BIN || "openshell", env, live, log });
  }

  /**
   * Replaces the policy on each harness's project sandboxes that exist now, so a config change (an approved
   * sandbox proposal, docs/sandbox-proposals.md) reaches idle sandboxes without a runner restart. boot runs it
   * after a deploy; the control route POST /v1/sandbox/reapply-policies runs it on an approval.
   */
  async function reapplyPolicies() {
    const projectNames = [...configs.values()].map((cfg: Json) => cfg.project);
    const refreshed: string[] = [];
    const failed: Array<{ harness: string; why: string }> = [];
    for (const adapter of adapters.values()) {
      try {
        await adapter.reapplyPolicy?.(projectNames, log);
        refreshed.push(adapter.harness);
      } catch (error: Json) {
        failed.push({ harness: adapter.harness, why: error.message });
      }
    }
    for (const f of failed) log(`${f.harness}: policy refresh failed: ${f.why}`);
    return { refreshed, failed };
  }

  /** Runs a schedule's tick now; fails 404 for an unknown schedule and 429 within MANUAL_RUN_GAP_MS of the last one. */
  function runSchedule(name: Json, caller = "unknown") {
    if (!durable.hasSchedule(name)) fail(404, "Unknown schedule");
    const at = now();
    if (at - (manualAt.get(name) ?? -Infinity) < MANUAL_RUN_GAP_MS) fail(429, `Wait ${MANUAL_RUN_GAP_MS / 1000} seconds between manual runs`);
    manualAt.set(name, at);
    return durable.runScheduled(name).then((result: Json) => {
      log(`manual run of ${name} as ${result.id} (${result.status}) by ${caller}`);
      return result;
    });
  }

  // A bus event: a phone reply to an owned approval, or a message for an owned session.
  async function onNtfy(cfg: Json, topic: Json, ev: Json) {
    const reply = parsePhoneReply(ev.message || "");
    if (reply && topic === broadcastTopic(cfg.project)) {
      // Only a reply the bus stamped operator-verified answers an owned approval; a shared-token reply grants nothing.
      if (!APPROVAL_ID.test(reply.id) || ev.verified !== true) return;
      for (const s of sessions.values()) {
        const card = s.pending.get(reply.id);
        const decision = card ? replyDecision(card, reply.answer) : null;
        if (decision) await respond(s.record.address, reply.id, decision.answers ? { answers: decision.answers } : { decision: decision.behavior, ...(decision.scope ? { scope: decision.scope } : {}) }).catch((error: Json) => log(`reply failed: ${error.message}`));
      }
      return;
    }
    const broadcast = topic === broadcastTopic(cfg.project);
    const m = parseEnvelope(ev.message || "");
    if (!m && broadcast) return deliverPlain(cfg, ev);
    // fetch_origin (lib/fetch-origin.ts): a sandbox session asks its runner to bring origin into the clone.
    if (broadcast && m?.kind === "fetch-origin" && isValidName(m.from) && APPROVAL_ID.test(String(m.id)) && SESSION_LABEL.test(String(m.session))) {
      const s = sessions.get(`${m.from}#${m.session}`);
      const answer = (reason: "done" | "failed", extra: Json = {}) =>
        publish(cfg, topic, fetchOriginEnd(cfg, String(m.id), reason, extra), { title: "fetch origin" }).catch(() => undefined);
      if (!s) return void await answer("failed", { why: `no runner session ${m.from}#${m.session}` });
      if (!s.live?.fetchOrigin) return void await answer("failed", { why: "this session has no sandbox clone to fetch into" });
      if (s.fetching) return void await answer("failed", { why: "a fetch is already running for this session" });
      s.fetching = true;
      // Off the pump: a slow origin must not hold up message delivery to every session.
      void Promise.resolve().then(() => s.live.fetchOrigin(String(m.ref || "main"))).then(
        (r: Json) => answer("done", { sha: r.sha, count: r.count }),
        (error: Json) => answer("failed", { why: error?.message || String(error) })
      ).finally(() => { s.fetching = false; });
      return;
    }
    // request_pr (lib/sandbox-pr.ts): a runner-owned session asks its runner to push its branch and open its PR.
    if (broadcast && m?.kind === "pr-request" && isValidName(m.from) && APPROVAL_ID.test(String(m.id)) && SESSION_LABEL.test(String(m.session))) {
      void openSessionPr(cfg, topic, `${m.from}#${m.session}`, String(m.id), typeof m.note === "string" ? m.note.slice(0, PR_NOTE_MAX) : "");
      return;
    }
    if (m?.kind !== "msg" || typeof m.body !== "string" || !isValidName(m.from)) return;
    const sender = typeof m.session === "string" && SESSION_LABEL.test(m.session) ? m.session : "";
    const attachment = attachmentOf(ev);
    const item = (s: Json) => ({
      id: ev.id, from: sender ? `${m.from}#${sender}` : m.from, to: s.record.address, ts: typeof m.ts === "string" ? m.ts : "", body: m.body,
      ...(m.operatorThread === true && m.from === "operator" ? { operatorThread: true } : {}),
      ...(m.from === "operator" && m.system === true ? { system: true } : {}),
      ...(operatorVerified(ev, m) ? { verified: true } : {}),
      ...(m.from === "operator" && broadcast ? { operatorBroadcast: true } : {}),
      ...(m.urgent === true ? { urgent: true } : {}),
      ...(m.priority === "fyi" ? { priority: "fyi" } : {}),
      ...(m.from === "operator" && typeof m.mentionedIn === "string" ? { mentionedIn: m.mentionedIn } : {}),
      ...(attachment ? { attachment: localizedAttachment(cfg, attachment) } : {}),
    });
    if (typeof m.toSession === "string") {
      // A direct message or @mention for one owned session.
      if (!SESSION_LABEL.test(m.toSession)) return;
      const s = sessions.get(`${m.to}#${m.toSession}`);
      if (s) await deliver(cfg, s, item(s), m.urgent === true, m.from, sender, true);
    } else if (broadcast && m.to === "all") {
      // A project-chat post reaches an owned session only when it @mentions that session or its harness.
      // A start-only post addresses the session its tag starts. A direct message is handled above and always wakes.
      if (m.from === "operator" && m.startOnly === true) return;
      for (const s of sessions.values()) {
        if (!mentionsAgent(m.body, { peer: s.record.harness, session: s.record.label })) continue;
        await deliver(cfg, s, item(s), m.urgent === true, m.from, sender, true);
      }
    }
  }

  // Raw project-chat text reaches an owned session only when it @mentions that session or its harness.
  async function deliverPlain(cfg: Json, ev: Json) {
    const text = (ev.message || "").trim();
    if (!text || parseQuestionText(text)) return;
    for (const s of sessions.values()) {
      if (!mentionsAgent(text, { peer: s.record.harness, session: s.record.label })) continue;
      await deliver(cfg, s, { id: ev.id, from: "ntfy", to: "all", ts: "", body: text.slice(0, MAX_BODY_CHARS), operatorBroadcast: true, ...(operatorVerified(ev, null) ? { verified: true } : {}) }, false, "ntfy", "", true);
    }
  }

  // A direct message to a closed owned session wakes it. While a wake runs, the message joins that wake's queue.
  // A session seen online outside the runner is left to the hooks and live delivery.
  async function wake(cfg: Json, s: Json, message: Json) {
    const address = s.record.address;
    if (seenOutside(cfg, address)) return;
    const inflight = wakeTail.get(address);
    if (inflight) {
      await durable.send(inflight.id, WAKE_TOPIC, message, { dedupe: `ntfy:${message.id}` });
      return;
    }
    await startWake(cfg.project, address, [message]);
  }

  // Queues one inbox item as the session's next input; skips other projects and the session's own messages.
  async function deliver(cfg: Json, s: Json, message: Json, urgent: Json, from: Json, sender: Json, isDirect = false) {
    if (s.record.project !== cfg.project) return;
    if (from === s.record.harness && (!sender || sender === s.record.label)) return;
    // The operator's own words feed the pad's constraints; a peer's are untrusted and never copied (piece 4).
    if (!s.record.padOff && (from === "operator" || message.operatorBroadcast === true)) recordPadConstraints(s.cfg, s.record.address, "operator", message.body);
    const fyi = message.priority === "fyi";
    // A direct or operator message to a child waiting on its PR keeps it open (armPrClose).
    if (s.prClose && !fyi && (isDirect || from === "operator" || message.operatorBroadcast === true)) {
      clearTimeout(s.prClose);
      s.prClose = undefined;
    }
    if (s.record.status === "ended" || s.closing || wakeTail.has(s.record.address)) {
      // A spawned child its parent is closing stays closed: a wake would rerun a finished task. An fyi wakes nothing;
      // it stays in the session's inbox.
      if (isDirect && !fyi && !s.record.builder && !(s.closing && s.record.spawn)) await wake(cfg, s, message);
      return;
    }
    // A live session gets the message only after any attachment is in the shared cache, so it reads the file
    // rather than downloading it again.
    const [cached] = await cacheAttachmentsWithin({ ...cfg, peer: s.record.harness, session: s.record.label }, [message], { budgetMs: ATTACHMENT_BUDGET_MS });
    const text = formatInbox([cached as Json], { session: s.record.label, peer: s.record.harness });
    await send(s.record.address, { text, steer: !fyi, fyi, messageIds: [message.id], dedupe: `ntfy:${message.id}:${s.record.label}`, ...(isDirect && !s.record.builder ? { wake: message } : {}) }).catch(async (error: Json) => {
      // A close that began while the attachment cached turns the delivery into a wake.
      if (s.closing && isDirect && !fyi && !s.record.builder && !s.record.spawn) return wake(cfg, s, message);
      log(`delivery failed: ${error.message}`);
    });
  }

  // Streams the broadcast topic and each loaded harness's inbox from the stored cursor, reconnecting with backoff.
  async function watchProject(cfg: Json) {
    const topics = [broadcastTopic(cfg.project), ...[...adapters.keys()].map((h) => inboxTopic(cfg.project, h))];
    const key = `ntfy-cursor:${cfg.project}`;
    let since = (await durable.getKv(key)) || String(Math.floor(now() / 1000));
    let backoff = 1000;
    // Set once the current outage has had its first failure logged; a stream open ends the outage.
    let outageLogged = false;
    while (!watchers.signal.aborted) {
      try {
        const onReset = () => log(`bus replayed ${cfg.project} from the oldest event (unknown cursor)`);
        for await (const ev of streamEvents(cfg, topics, { since, signal: watchers.signal, onOpen: () => { backoff = 1000; outageLogged = false; }, onReset })) {
          await onNtfy(cfg, ev.topic, ev);
          since = ev.id;
          await durable.setKv(key, since);
        }
      } catch (error: Json) {
        // Log an outage's first failure once, so a persistent rejection leaves a trace; an idle reconnect is normal.
        if (!watchers.signal.aborted && !isStreamIdleTimeout(error) && !outageLogged) {
          outageLogged = true;
          // A failed fetch carries its reason in cause (ECONNREFUSED), not in message ("fetch failed").
          log(`bus stream for ${cfg.project} failed: ${error?.cause?.code || error?.message || error}`);
        }
      }
      if (watchers.signal.aborted) break;
      await delay(backoff, undefined, { signal: watchers.signal }).catch(() => {});
      backoff = Math.min(backoff * 2, STREAM_RETRY_MAX_MS);
    }
  }

  /** Stops watching, aborts workflows where they wait (open steps are cut at the next boot), closes handles. */
  async function stop() {
    stopped = true;
    // Closing a handle must not release its sandbox: sessions idle across a restart resume into theirs.
    for (const adapter of adapters.values()) adapter.suspend?.();
    clearInterval(pumpTimer);
    pumpTimer = null;
    clearInterval(reapTimer);
    reapTimer = null;
    clearInterval(queueTimer);
    queueTimer = null;
    clearInterval(sweepTimer);
    sweepTimer = null;
    watchers.abort();
    for (const s of sessions.values()) clearTimeout(s.prClose);
    await durable.close();
    for (const s of sessions.values()) {
      for (const timer of s.timers.values()) clearTimeout(timer);
      s.timers.clear();
      await s.live?.close().catch(() => {});
      s.live = null;
      await s.publishing;
    }
    for (const adapter of adapters.values()) await adapter.shutdown().catch(() => {});
  }

  async function harnesses() {
    return Promise.all([...adapters.values()].map(async (a) => ({ harness: a.harness, capabilities: a.capabilities, ...(await a.available(env).catch((e: Json) => ({ ok: false, detail: e.message }))) })));
  }

  const entryOf = (name: Json) => {
    const entry = scheduleEntries.find((item) => item.name === name);
    if (!entry) return {};
    const session = sessionOfCommand(entry.command);
    return { command: entry.command, cwd: entry.cwd, ...(session ? { session } : {}) };
  };

  return {
    holdTurns: (ttlMs: number) => turnHold.hold(ttlMs), releaseTurns: () => turnHold.release(), turnHold: () => turnHold.state(),
    start, queuedStarts, cancelQueued, continueBuilder, startPattern, advancePattern, cancelPattern, reapPatternRuns, wakeOnFailedChecks, send, restart, interrupt, compact, respond, setModel, setMode, close, closeChild, boot, stop, harnesses, deliveries, pump: pumpDeliveries, reapplyPolicies,
    list: () => [...sessions.values()].map(view),
    // Each schedule with the command and folder its schedules.json entry names, and the session it resumes.
    schedules: async () => ({ schedules: (await durable.schedules()).map((s: Json) => ({ ...s, ...entryOf(s.name) })), configError: scheduleErrors }),
    // One schedule's ticks, each with the session its command resumes so the UI can open that run's timeline.
    scheduleRuns: async (name: Json) => {
      const session = sessionOfCommand(scheduleEntries.find((item) => item.name === name)?.command);
      return (await durable.scheduleRuns(name)).map((run: Json) => (session ? { ...run, session } : run));
    },
    runSchedule,
    get: (address: string) => view(find(address)),
    models: (harness: string) => adapterOf(harness).listModels(env),
    commands: (harness: string, project: Json) => {
      if (!configs.has(project)) fail(400, "Unknown project");
      return adapterOf(harness).listCommands(projectRoot(project, env), env);
    },
    context: async (address: string) => (await (await liveHandle(find(address))).contextUsage?.()) ?? null,
    settle: () => Promise.all([...sessions.values()].map((s) => s.publishing)),
  };
}
