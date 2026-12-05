import { SEND_CONFIRMATION } from "../lib/send-confirmation.js";
import { landReviews, mergeReview, type Receipt } from "./land-reviews.ts";
import { HOST_CHECKOUT, LandRefused, deployedField, hostLand } from "../../lib/land.ts";
import { isProjectPaused, PROJECT_PAUSED, setProjectPaused } from "../../lib/project-pause.ts";
import { terminalHasDraft } from "../../lib/terminal-draft.ts";
import { EventType } from "@ag-ui/core";
import { operatorPrompt, publishMode as publishModeAll } from "../../lib/mode.ts";
import { buildEvent, encodeEnvelope, envelopeToEvent, projectEvent, readWireRecord } from "../../lib/agui.ts";
import { ACTIVITY_BATCH, STREAM_ERROR } from "../lib/ui-events.js";
import { execFile } from "node:child_process";
import { mkdirSync, watch } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { buzzes, readAlertLevel, writeAlertLevel } from "../../lib/alerts.ts";
import { MAX_BODY_CHARS, autoDefaults, loadConfig, loadProjects, activityTopic, startDefaultSetting, startPlaceSetting, broadcastTopic, configDir, stateDir, inboxTopic, receiptsTopic, statusTopic, threadTopic, SESSION_LABEL, isGithubLogin, isValidName } from "../../lib/config.ts";
import { ACTIVITY_TYPES } from "../../lib/activity.ts";
import { stripControl } from "../../lib/format.ts";
import { withOperatorToken } from "../../lib/operator-token.ts";
import { ensureApprovalKey, signApproval } from "../../lib/approval-signer.ts";
import { approvalInputHash } from "../../lib/signed-approval.ts";
import { signedSummary } from "../../lib/approval-request.ts";
import { MESSAGE_MAX_BYTES, latestStatuses, changeQueuedMessage, queuedMessage, markUrgent, parseEnvelope, sendMessage } from "../../lib/messaging.ts";
import { ATTACHMENT_MAX_BYTES, imageAttachment } from "../../lib/attachment.ts";
import { IMAGE_FILE, TEXT_FILE, attachmentOf, ensureAttachment, cachedAttachment, readAttachmentFile } from "../../lib/attachment-cache.ts";
import { publish, type Cfg } from "../../lib/messaging.ts";
import { openQuestions, parseQuestionText } from "../../lib/questions.ts";
import { approvalEnd, readReply } from "../../lib/operator.ts";
import { PR_TOOL } from "../../lib/pr-card.ts";
import { disposeSession, listSessions, sessionPlace, worktreeGone } from "../../lib/sessions/registry.ts";
import { readState, statePath } from "../../lib/state.ts";
import { readReceipts } from "../../lib/receipts.ts";
import { controlSession } from "../../lib/sessions/control.ts";
import { interruptSession } from "../../lib/sessions/control.ts";
import { slashCommand } from "../../lib/slash.ts";
import { readContext } from "../../lib/usage.ts";
import { parseCommand } from "../lib/slash-commands.js";
import { startModes } from "../lib/start-mode.js";
import { APPROVAL_ID, CLAUDE_SWITCH_MODES, END_REASONS, cleanQuestions, parseChoice, replyDecision } from "../../lib/approvals.ts";
import { START_HARNESSES, availableHarnesses, availablePlaces, claudePermissionFor, defaultStartPlace, openshellHarnesses, openshellRunner, projectRoot, checkPrompt, startSession } from "../../lib/sessions/launch.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { codeModeDefault } from "../../lib/code-mode.ts";
import { cleanName } from "../../lib/sessions/registry.ts";
import { REF_NAME_MAX, gitRunner, listBranches, listWorktrees, parseWorktreeList, pickedWorktree, prHead, refInputError, untrackedDiff } from "../../lib/sessions/git-refs.ts";
import { listModels } from "../../lib/models.ts";
import { LIMIT_TOOL, chooseLimit, limitEndMessage, skipLimit } from "../../lib/limit-alert.ts";
import { SANDBOX_CHANGE_TOOL, announceChangeDecision, applySandboxChange, denySandboxChange, sandboxCardSummary } from "../../lib/sandbox-proposal.ts";
import { limitEndNotice } from "../../lib/start-limit.ts";
import { closedProjectNames, readProjectsFile, removeProject, setProjectClosed } from "../../lib/catalog/projects.ts";
import { createTeam } from "../../lib/catalog/roster.ts";
import { deleteTeam, listTeams, teamTask } from "../../lib/catalog/teams.ts";
import { clearFields, modelFields, sessionHistory } from "../../lib/session-events.ts";
import { compactionFields } from "../../lib/compaction.ts";
import { checkTeamText, copyPattern, listPatterns, removableNames, removePattern, savePattern, saveTeamText, teamTemplates, teamTextOf } from "../../lib/catalog/patterns.ts";
import { authorModel, authorTeam, saveAuthoredTeam } from "../../lib/catalog/author.ts";
import { downReason, listOwned, readOwned, setNextPermission } from "../../lib/sessions/registry.ts";
import { requestTeamPermission } from "../../lib/team-permission.ts";
import { builderAssignment, recoverBuilder, stoppedBuilder } from "../../lib/builder.ts";
import { REVIEW_ACTIONS, STATUSES, TaskNotFoundError, openTasks } from "../../lib/tasks.ts";
import { priorityOf } from "../../lib/task-order.ts";
import { mentions, mentionedNames, mentionedTeams, startOnlyMentions, messageDestinations } from "../lib/message-routing.js";
import { taskTags } from "../lib/task-tags.js";
import { shippedTasks } from "./shipped.ts";
import { ourMetadata } from "../../lib/names.ts";
import { taskBoard } from "./task-board.ts";
import { advanceRun, listRuns, rolesByAddress, startRun } from "../../lib/pattern-runs.ts";
import { formatTeamOrchestrator } from "../../lib/format.ts";
import { activityRows, groupSubagents, summarize, turnStarts } from "../lib/activity-rows.js";
import { childRuns } from "../lib/child-subagents.js";
import { fallbackName, sessionCounts, shownOnline, visibleWake, waitingOn } from "../lib/session-state.js";
import { createHostedUi } from "./hosted.ts";
import { createAuth, type Auth } from "./auth.ts";
import { createHub } from "./hub.ts";
import { sendToThread } from "../../lib/thread-channels.ts";
import { readerCopy } from "../../lib/thread-listening.ts";
import { createPush, notice, type Notice } from "./push.ts";
import { createDispatcher } from "./dispatch.ts";
import { idleUnreachable } from "../../lib/deliver-push.ts";
import { runnerClient, runnerUp } from "../../runner/client.ts";
import { runnerSocket } from "../../runner/control.ts";
import { CLAUDE_CLI_MODES, runnerModeOfClaude } from "../../runner/contract.ts";
import { readScheduleRuns, readSchedules } from "./schedules.ts";
import { rankLessons, readProjectLessons } from "../../lib/lessons.ts";
import { ConcurrencyWriteError, concurrencyView, writeConcurrency } from "../../lib/concurrency.ts";
import { quotedReply, splitQuotedReply, usableReplyId } from "../lib/reply-quote.js";
import { answerMessage, answerText, terminalMessages } from "../lib/operator-messages.js";
import { A2UI_ACTIVITY, choiceAnswers, surfaceAnswer, surfaceOf } from "../lib/a2ui.js";
import { prAnswer, prSurfaceOf } from "../lib/a2ui-pr.js";
import { runTerminalUi } from "./run-terminal.ts";
import { runInTerminalEnabled, runWaitingSessions } from "../../lib/run-terminal.ts";
import { projectThreads } from "./threads.ts";
import { THREAD_ID } from "../../lib/threads.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- browser actions, bus events, session records and store rows are JSON
type Json = any;
type Push = ReturnType<typeof createPush>;
/** createUi's options; each injected function defaults to the real one, so tests swap any of them. */
export type UiOptions = {
  cfg?: Json; projects?: Json[]; allowedOrigin?: string; control?: typeof controlSession; interrupt?: typeof interruptSession;
  setMode?: typeof publishMode; env?: NodeJS.ProcessEnv; start?: typeof startSession;
  // Codex, Cursor and OpenCode agent starts go to the runner; the served UI turns it on.
  runnerStarts?: boolean; models?: typeof listModels; push?: Push | null;
  auth?: Auth | null; runner?: typeof runnerClient; hasDraft?: typeof terminalHasDraft; hosted?: boolean; landingCheckout?: string;
  runMergeReview?: typeof mergeReview; land?: typeof hostLand;
  /** The thread store client per project; tests and the UI fixture pass an in-memory one. */
  threadClient?: (cfg: Json) => Json;
};
/** The land-reviews run the snapshot reports. */
type Landing = { running: boolean; receipts: Receipt[]; error?: string; finished?: boolean };

export { mentionedNames, mentionedTeams, startOnlyMentions };

const INSTANCE = Symbol.for("temmo.ui");
const shared = globalThis as typeof globalThis & { [INSTANCE]?: Json };
const ACTIONS = ["history", "messages", "send", "reply", "nudge", "queue", "compact", "model", "wake", "afk", "alerts", "close", "reopen", "delete","approve", "a2ui", "start", "models", "dispose", "team", "interrupt", "end", "command", "pattern", "decide", "move-task", "continue-builder", "recover-builder", "project-pause", "land-reviews", "land", "create-pr", "review", "skip", "request-outcome", "approve-outcome", "accept-outcome", "thread", "clear-history"];
const HOSTED_ACTIONS = new Set(["history", "messages", "send", "reply", "afk", "approve", "a2ui", "skip"]);
const START_GAP_MS = 10_000;
const REFRESH_MS = 10_000;
const PARENT = /^[a-z0-9-]{1,24}#[a-f0-9]{16}$/;
// Bases tried in order when a thread names none, or its own no longer resolves.
const THREAD_BASES = ["origin/HEAD", "main"];
const STARTABLE_CACHE_MS = 60_000;
const ANSWER_MAX_CHARS = 2000;
const MODES = ["on", "off", "quiet"];
const MAX_REQUEST_BYTES = 32768;
const ONLINE_MS = 30 * 60_000;
const KEEPALIVE_MS = 25_000;
// Finished subagent runs the sidebar lists per session.
const FINISHED_RUNS = 10;
const PUSH_DELAY_MS = 25;
// The next flush waits this many times the last flush's cost, so snapshot building takes at most a fifth of the event loop.
const PUSH_COST_FACTOR = 4;
const MAX_MESSAGES = 100;
// Milestone posts the Recent progress view lists, newest first, across projects.
const MAX_PROGRESS = 50;
const SCHEDULE_NAME = /^[a-z0-9-]{1,40}$/;
// Characters of the replied message sent with a reply; the browser shows the first 80.
const QUOTE_MAX = 200;
const IMPORTANT = /^IMPORTANT, the agent waits for this answer: /;
const SKIPPED_PROGRESS = "Skipped by operator";
// The hub keeps the newest 500 events per topic; 3 MB of cached history covers 500 full 4 KB activity envelopes.
const ACTIVITY_TAIL_BYTES = 3 * 1024 * 1024;
const ACTIVITY_TEXT_MAX = 8192;
const ACTIVITY_NAME_MAX = 128;
const RECIPIENTS_MAX = 5000;
// Notify only for items this recent that still wait on the operator; older history was seen or has closed.
const NOTIFY_RECENT_MS = 15 * 60_000;
const NOTIFY_RETRY_MS = 30_000;
const IMPORTANT_PREFIX = "IMPORTANT, the agent waits for this answer: ";
const PUSH_ACTIONS = ["key", "subscribe", "test"];
// A review diff is plain text in one response; past this it is a download, not a phone view.
const DIFF_MAX_BYTES = 4 * 1024 * 1024;
// Largest untracked file the thread diff shows as an addition.
const UNTRACKED_FILE_BYTES = 512 * 1024;
const REF_KINDS = ["branches", "worktrees"];
const PR_QUERY = /^#([1-9][0-9]{0,6})$/;
// A question or approval reply the UI sent for a signed-in user names them in its reply title.
const REPLY_TITLE = /^Reply from operator \(([^)]+)\)$/;
const encoder = new TextEncoder();
const runFile = promisify(execFile);

// A channel copy's post id (lib/messaging.ts MESSAGE_ID).
const CHANNEL_POST_ID = /^[a-zA-Z0-9-]{1,64}$/;
const peerOf = (address: string) => String(address || "").split("#")[0];
const replyTitle = (cfg: Json, by?: string) => "Reply from " + cfg.peer + (by ? ` (${by})` : "");
const replyBy = (event: Json) => { const by = REPLY_TITLE.exec(event.title || "")?.[1]; return isGithubLogin(by) ? by : undefined; };

// Operator AFK mode for every project's agents, by the signed-in user if any; throws when any project's publish fails.
export async function publishMode(cfgs: Json, mode: Json, by: string | undefined) {
  const failed = (await publishModeAll(cfgs, mode, by ? { by } : {})).filter(r => !r.ok);
  if (failed.length) throw new Error(`Mode publish failed for ${failed.map(r => r.project).join(", ")}`);
}

// Latest operator mode envelope in the given events; none means off.
function latestMode(events: Json) {
  let latest = { mode: "off", at: 0 };
  for (const event of events) {
    const envelope = parseEnvelope(event.message);
    if (envelope?.kind !== "mode" || envelope.from !== "operator" || !MODES.includes(envelope.mode as string)) continue;
    const at = Number(envelope.ts) || event.time * 1000;
    if (at >= latest.at) latest = { mode: envelope.mode as string, at };
  }
  return latest;
}

const FILE_NAME = IMAGE_FILE;
const activityCache = new WeakMap();

const cleanText = (value: Json, max: number) => typeof value === "string" && value ? stripControl(value).slice(0, max) : undefined;

// One activity row per valid activity envelope; anything else on the topic is dropped. Cached per event object.
function activityItem(event: Json) {
  if (activityCache.has(event)) return activityCache.get(event).item;
  const record = readWireRecord(event.message);
  const original = record && record.v !== 1 ? record : null;
  const e = original ? projectEvent(original) : record;
  let item: Json = null;
  if (e?.kind === "activity" && isValidName(e.from) && typeof e.session === "string" && SESSION_LABEL.test(e.session) && ACTIVITY_TYPES.includes(e.type)) {
    item = { id: event.id, time: event.time, agent: e.from + "#" + e.session, harness: cleanText(e.harness, 10) || "other", type: e.type };
    for (const [key, max] of [["tool", ACTIVITY_NAME_MAX], ["callId", ACTIVITY_NAME_MAX], ["input", ACTIVITY_TEXT_MAX], ["output", ACTIVITY_TEXT_MAX]] as [string, number][]) {
      const value = cleanText(e[key], max);
      if (value) item[key] = value;
    }
    if (e.type === "prompt" && e.system === true) item.system = true;
    const compaction = e.compaction ? compactionFields(e.compaction) : null;
    if (compaction) item.compaction = compaction;
    if (e.clear) item.clear = clearFields(e.clear);
    const modelSwitch = e.modelSwitch ? modelFields(e.modelSwitch) : null;
    if (modelSwitch) item.modelSwitch = modelSwitch;
    const attachment = attachmentOf(event, { text: true });
    if (attachment) item.attachment = attachment;
    // A subagent's rows carry its run; the envelope's agent becomes subagent because agent already names the session.
    const run = cleanText(e.agent?.id, ACTIVITY_NAME_MAX);
    if (run) item.subagent = { id: run, type: cleanText(e.agent.type, ACTIVITY_NAME_MAX) || "" };
  }
  activityCache.set(event, { item, original });
  return item;
}

function activityFrame(source: Json) {
  const cached = activityCache.get(source);
  if (cached.frame) return cached.frame;
  const { item: row, original } = cached;
  const { id, time, agent, subagent, attachment, ...fields } = row;
  const [from, session] = agent.split("#");
  const runId = original?.runId ?? ourMetadata(original?.metadata)?.runId;
  const run = typeof runId === "string" && {
    type: original.type, runId, parentRunId: original.parentRunId, outcome: original.outcome, input: original.input,
  };
  const event = envelopeToEvent({
    v: 1, kind: "activity", from, session, ts: time * 1000, ...fields,
    ...(subagent ? { agent: subagent } : {}),
  }, { id: original?.type === EventType.TOOL_CALL_RESULT ? original.messageId : id, run });
  cached.frame = { ...event, metadata: { ...event.metadata, temmoUi: { id, time, attachment } } };
  return cached.frame;
}

// One chat entry per bus event; status and alert envelopes are skipped.
// Decoded once per bus event: the thread feed decodes the project topic once per thread session, and every view re-reads it.
const entryCache = new WeakMap<object, Json>();

function entry(event: Json): Json {
  if (!event || typeof event !== "object") return decodeEntry(event);
  if (!entryCache.has(event)) entryCache.set(event, Object.freeze(decodeEntry(event)));
  return entryCache.get(event);
}

function decodeEntry(event: Json): Json {
  const item = baseEntry(event);
  const attachment = item && attachmentOf(event);
  return attachment ? { ...item, attachment } : item;
}

function baseEntry(event: Json): Json {
  const { message, id, time } = event;
  const envelope = parseEnvelope(message);
  if (!envelope || envelope.kind === "question") {
    const question = parseQuestionText(envelope || message);
    if (question) return { id, time, kind: "Question", sender: question.sender, from: question.sender, body: question.body, question: question.id };
  }
  if (envelope) {
    if (envelope.kind === "approval" || envelope.kind === "approval-view") return approvalEntry(event, envelope);
    if (envelope.kind !== "msg" || typeof envelope.body !== "string") return null;
    // System messages can use the operator address for reply routing.
    const system = envelope.system === true;
    const sender = system ? "system" : envelope.session ? `${envelope.from}#${envelope.session}` : envelope.from;
    const to = envelope.toSession ? `${envelope.to}#${envelope.toSession}` : envelope.to;
    const by = !system && envelope.from === "operator" && isGithubLogin(envelope.by) ? { by: envelope.by } : {};
    // A reply to a message names it as replyOf; replyTo stays the answer link to a question.
    return { id, time, kind: "Message", sender, from: sender, to, body: envelope.body, thread: envelope.operatorThread === true, ...(typeof envelope.channel === "string" && CHANNEL_POST_ID.test(envelope.channel) ? { channelOf: envelope.channel } : {}), ...(system ? { system: true } : {}), ...(envelope.urgent === true ? { urgent: true } : {}), ...(envelope.startOnly === true ? { startOnly: true } : {}), ...(typeof envelope.replyTo === "string" && envelope.replyTo ? { replyOf: envelope.replyTo } : {}), ...(typeof envelope.mentionedIn === "string" ? { mentionedIn: envelope.mentionedIn } : {}), ...by };
  }
  const reply = readReply(event);
  const by = replyBy(event);
  if (reply && !reply.skipped) return { id, time, kind: "Reply", sender: "ntfy", from: "ntfy", body: reply.answer, question: reply.id, ...(by ? { by } : {}) };
  return { id, time, kind: "Message", sender: "ntfy", from: "ntfy", body: message };
}

// A permission request or AskUserQuestion choice a hook is waiting on; its state comes from replies and its end envelope.
function approvalEntry({ id, time }: { id: string; time: number }, e: Json): Json {
  if (!isValidName(e.from) || !APPROVAL_ID.test(e.id) || (e.session !== undefined && !SESSION_LABEL.test(e.session))) return null;
  const sender = e.session ? `${e.from}#${e.session}` : e.from;
  // A create-PR request is approval-shaped on the wire but is not a permission ask: the tap runs host-side (openPrRequest).
  if (e.tool === PR_TOOL && e.questions === undefined) {
    const note = cleanText(e.summary, 300) || "";
    return { id, time, kind: "CreatePr", sender, from: sender, body: note, createPr: { id: e.id, harness: cleanText(e.harness, 10) || "other", note } };
  }
  // A sandbox change card shows the summary derived from the change the tap applies, never the agent's own summary text.
  if (e.tool === SANDBOX_CHANGE_TOOL) {
    const summary = e.kind === "approval" && e.questions === undefined ? sandboxCardSummary(e.change, e.reason) : null;
    if (!summary) return null;
    e = { ...e, summary };
  }
  const questions = e.questions === undefined ? undefined : cleanQuestions(e.questions);
  if (questions === null) return null;
  // A signed-approval card (lib/approval-request.ts): the UI hashes and summarises the exact input itself, never trusting the agent's summary.
  if (e.signed !== undefined) {
    const input = e.signed?.input;
    if (questions || e.kind !== "approval" || !e.session || typeof e.tool !== "string" || cleanText(e.tool, ACTIVITY_NAME_MAX) !== e.tool
      || !input || typeof input !== "object" || Array.isArray(input)) return null;
    e = { ...e, summary: signedSummary(e.reason, input), signedFor: { session: e.session, inputHash: approvalInputHash(e.tool, input) } };
  }
  const approval = {
    id: e.id, harness: cleanText(e.harness, 10) || "other", tool: cleanText(e.tool, ACTIVITY_NAME_MAX) || "tool",
    summary: cleanText(e.summary, 300) || "", expiresAt: Number.isSafeInteger(e.expiresAt) ? e.expiresAt : 0,
    ...(questions ? { questions } : {}), ...(e.kind === "approval-view" ? { terminal: true } : {}), ...(e.owned === true ? { owned: true } : {}),
    ...(typeof e.switchTo === "string" && CLAUDE_SWITCH_MODES.has(e.switchTo) ? { switchTo: e.switchTo } : {}),
    ...(e.signedFor ? { signed: e.signedFor } : {}),
  };
  return { id, time, kind: "Approval", sender, from: sender, body: approval.summary, approval };
}

// Outcome of each approval and the answers to each question (with who sent them), from the broadcast topic's replies and end envelopes.
function outcomes(events: Json) {
  const ends = new Map();
  const endMeta = new Map();
  const replies = new Map();
  const senders = new Map();
  for (const event of events) {
    const match = readReply(event);
    if (match && !match.skipped) {
      if (!replies.has(match.id)) { replies.set(match.id, []); senders.set(match.id, []); }
      replies.get(match.id).push(match.answer);
      senders.get(match.id).push(replyBy(event));
      continue;
    }
    const e = parseEnvelope(event.message);
    if (e?.kind === "approval-end" && APPROVAL_ID.test(e.id as string) && END_REASONS.includes(e.reason as string) && !ends.has(e.id)) {
      ends.set(e.id, e.reason);
      endMeta.set(e.id, e);
    }
  }
  return { ends, endMeta, replies, senders };
}

// The id an approval or question event opens, or a reply or end closes; null for any other event. Cached per event.
const promptIdCache = new WeakMap<object, string | null>();
const closerIdCache = new WeakMap<object, string | null>();
function promptId(event: Json): string | null {
  if (!promptIdCache.has(event)) {
    const item = entry(event);
    promptIdCache.set(event, item?.kind === "Approval" && !item.approval.terminal ? item.approval.id : item?.kind === "Question" && item.question ? item.question : null);
  }
  return promptIdCache.get(event) as string | null;
}
function closerId(event: Json): string | null {
  if (!closerIdCache.has(event)) {
    const match = readReply(event);
    const e = match && !match.skipped ? null : parseEnvelope(event.message);
    closerIdCache.set(event, match && !match.skipped ? match.id : e?.kind === "approval-end" && typeof e.id === "string" ? e.id : null);
  }
  return closerIdCache.get(event) as string | null;
}

/**
 * The hub's hold for a project channel: approvals and questions that no reply or end closed stay readable past the event
 * window, so an open decision is never dropped for its age or for how much was posted after it.
 */
export function holdOpenPrompts(candidates: Json[], later: Json[]): Json[] {
  const closed = new Set<string>();
  for (const event of [...candidates, ...later]) {
    const id = closerId(event);
    if (id) closed.add(id);
  }
  return candidates.filter(event => {
    const id = promptId(event);
    return id !== null && !closed.has(id);
  });
}

// The base, branch and worktreePath a start names; empty values count as unnamed.
function pickOf(given: Json) {
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined && value !== null && value !== ""));
}

function reject(status: Json, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function json(status: Json, value: Json) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

function sentStream(confirmed: Json, complete: Json) {
  const encoder = new TextEncoder();
  const line = (value: Json) => encoder.encode(JSON.stringify(value) + "\n");
  let canceled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(line(confirmed));
      void complete().then((result: Json) => {
        if (canceled) return;
        controller.enqueue(line(result));
        controller.close();
      });
    },
    cancel() { canceled = true; },
  });
  return new Response(body, {
    status: 201,
    headers: { "Content-Type": SEND_CONFIRMATION, "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
  });
}

const BUS_ERROR_CODES = new Map([
  ["ECONNREFUSED", "bus connection refused"], ["ECONNRESET", "bus connection reset"], ["ENOTFOUND", "bus host not found"],
  ["EAI_AGAIN", "bus host not found"], ["ETIMEDOUT", "bus request timed out"], ["EHOSTUNREACH", "bus host unreachable"], ["UND_ERR_SOCKET", "bus connection closed"],
]);

// Masks credentials that a URL, header or message may carry before it reaches the log.
function redact(text: unknown) {
  return String(text ?? "").replace(/\/\/[^/@\s]+@/g, "//***@").replace(/(bearer\s+|(?:token|auth|key|secret|password)=)[^&\s"';,]+/gi, "$1***");
}

// A short reason built only from error codes, statuses and names, never from free-form messages.
function failureReason(err: Json) {
  const causes = [err, err?.cause, ...(Array.isArray(err?.cause?.errors) ? err.cause.errors : [])].filter(Boolean);
  const code = causes.map((item: Json) => item.code).find((item: unknown) => typeof item === "string" && BUS_ERROR_CODES.has(item));
  if (code) return BUS_ERROR_CODES.get(code);
  if (causes.some((item: Json) => item.name === "TimeoutError" || item.name === "AbortError")) return "bus request timed out";
  if (Number.isInteger(err?.ntfyStatus)) return `bus answered HTTP ${err.ntfyStatus}`;
  return /^[A-Za-z]{1,40}$/.test(err?.name) ? `unexpected ${err.name}` : "unexpected error";
}

function failure(err: Json, route: string) {
  const status = err.status || ([401, 403].includes(err.ntfyStatus) ? 403 : err.ntfyStatus === 429 ? 429 : 502);
  if (!err.status) {
    const cause = err?.cause ? [err.cause.name, err.cause.code, err.cause.message].filter(Boolean).join(" ") : "none";
    const frame = [err, err?.cause].flatMap((item: Json) => String(item?.stack ?? "").split("\n")).find(line => line.trim().startsWith("at "))?.trim() ?? "unknown";
    console.error(redact(`temmo-ui: ${route} failed (${status}): ${err?.name}: ${err?.message}; cause: ${cause}; ${frame}`));
  }
  const message = err.status ? err.message : status === 403 ? "The bus token cannot access that channel"
    : status === 429 ? "The messaging service is rate limiting requests; try again shortly" : `Messaging service unavailable: ${failureReason(err)}`;
  return { status, message };
}

async function readBody(request: Request, limit: number) {
  if (!request.body) reject(400, "Expected a request body");
  const chunks = [];
  let size = 0;
  for await (const part of request.body as ReadableStream<Uint8Array>) {
    size += part.length;
    if (size > limit) reject(413, "Message too large");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

function jsonPayload(text: Json) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  reject(400, "Expected a JSON object");
}

async function payload(request: Request) {
  if (!request.body) reject(400, "Expected a JSON object");
  return jsonPayload((await readBody(request, MAX_REQUEST_BYTES)).toString());
}

async function imagePayload(request: Request) {
  const bytes = await readBody(request, ATTACHMENT_MAX_BYTES + MAX_REQUEST_BYTES);
  let form: FormData;
  try { form = await new Response(bytes, { headers: { "content-type": String(request.headers.get("content-type")) } }).formData(); }
  catch { reject(400, "Invalid image upload"); }
  const metadata = form.get("message");
  const file = form.get("image");
  if (form.getAll("message").length !== 1 || typeof metadata !== "string" || Buffer.byteLength(metadata) > MAX_REQUEST_BYTES
      || form.getAll("image").length !== 1 || !(file instanceof File)) reject(400, "Expected one image and its message");
  if (file.size > ATTACHMENT_MAX_BYTES) reject(413, "Image is over 15 MB");
  const input = jsonPayload(metadata);
  try { return { input, attachment: imageAttachment(file.name, Buffer.from(await file.arrayBuffer())) }; }
  catch (error: Json) { reject(400, error.message); }
}

// A Home card's context meter: the harness's last token count and window, only when a token count is recorded.
function cardContext(cfg: Json, agent: Json) {
  const { tokens, window } = readContext({ stateDir: cfg.stateDir, project: cfg.project, peer: agent.peer, session: agent.session } as Cfg);
  return tokens === null ? {} : { context: { tokens, window } };
}

// The clear marker's key: the project chat has no session.
const chatKey = (project: string, session: string) => JSON.stringify([project, session]);

function recipient(cfg: Json, target: Json, exact = false) {
  if (typeof target !== "string") reject(400, "Select a recipient");
  const [role, session, ...extra] = target.split("#");
  if (target === "all" && !exact) return role;
  if (!isValidName(role) || role === "all" || extra.length ||
      ((session !== undefined || exact) && (typeof session !== "string" || !SESSION_LABEL.test(session))) ||
      (cfg.peers.length && !cfg.peers.includes(role))) reject(400, "Invalid recipient");
  return role;
}

// CSRF guard for state-changing requests: the browser must send the UI's own origin.
export function assertSameOrigin(request: Request, allowedOrigin: string) {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const host = request.headers.get("host") || new URL(request.url).host;
  const local = /^127\.0\.0\.1(:\d+)?$/.test(host);
  const fromUi = (allowedOrigin && origin === allowedOrigin) || (local && origin === "http://" + host);
  if ((site && site !== "same-origin") || !fromUi) reject(403, "Same-origin request required");
}

// The project's task backend, or null when its projects.json "tasks" setting names none.
function tasksOf(name: Json, env: NodeJS.ProcessEnv) {
  try { return openTasks(name, env); } catch { return null; }
}

/**
 * Compacts through the runner when it owns the session: its adapters run the harness's own trigger (Claude /compact,
 * Codex thread/compact/start, OpenCode session.compact). Resolves null when the runner does not own the address, so the
 * caller falls back to lib/sessions/control.ts (a terminal session, or a session outside the runner). `runner` is the
 * runnerClient factory, injected in tests.
 */
async function runnerCompact(address: string, runner: Json, env: NodeJS.ProcessEnv) {
  const r = await runner({ socket: runnerSocket(env) }).compact(address).catch(() => null);
  if (!r || ![200, 409].includes(r.status) || !r.body) return null;
  return r.status === 200 ? r.body : { status: "failed", detail: r.body.error || "The runner refused the compaction" };
}

// The status events that keep a session online: a turn started or an AFK hold, reported within ONLINE_MS.
function statusOnline(state: Json) {
  return Boolean(state) && (state.event === "start" || state.event === "hold") && Date.now() - (Date.parse(state.ts) || 0) < ONLINE_MS;
}

// The runner's owned record for a session address, or null when the runner does not own that session.
function ownedRecord(cfg: Json, address: Json): Json {
  const owned: Json = readOwned(cfg, String(address).split("#")[1] ?? "");
  return owned?.address === address ? owned : null;
}

// An open runner-owned permission request with its session's mode, place and address, so the card can offer /mode.
function withModeControl(cfg: Json, address: Json, approval: Json): Json {
  if (!approval.owned || approval.questions || approval.state !== "pending") return approval;
  const owned = ownedRecord(cfg, address);
  if (!owned || owned.status === "ended" || typeof owned.permissionMode !== "string") return approval;
  return { ...approval, modeControl: { address, current: owned.permissionMode, place: typeof owned.place === "string" ? owned.place : "folder" } };
}

const IDLE_UNREAD = "Unread: the session is idle and takes no live push; it reads this at its next terminal turn";

// True when the runner holds this session (starting, running or idle-waiting); the runner delivers its messages itself.
function runnerHeld(cfg: Json, target: Json) {
  const owned = ownedRecord(cfg, target);
  return Boolean(owned) && owned.status !== "ended";
}

// A reply whose id the server cannot accept goes out as plain text quoting the original's first and last words.
function replyQuote(replyTo: string, body: Json, quote: Json) {
  if (usableReplyId(replyTo)) return { replyTo };
  return { quoted: true, body: quotedReply(body, originalOf(quote)) };
}

// The reply composer's copy of the original, {sender, body}; the server sends it as text, never as a link.
function originalOf(quote: Json) {
  const source = quote && typeof quote === "object" && !Array.isArray(quote) ? quote : null;
  if (!source) return {};
  return { sender: typeof source.sender === "string" ? source.sender : "", body: typeof source.body === "string" ? source.body : "" };
}

export function createUi({ cfg, projects: configs = cfg ? [cfg] : [], allowedOrigin = "", control = controlSession, interrupt = interruptSession, setMode = publishMode, env = process.env, start: launch = startSession, runnerStarts = false, models = listModels, push: notifier = null, auth = null, runner = runnerClient, hasDraft = terminalHasDraft, hosted = false, landingCheckout = HOST_CHECKOUT, runMergeReview = mergeReview, land = hostLand, threadClient: threadClientOf }: UiOptions) {
  if (!configs.length) throw new Error("No temmo project is configured");
  for (const item of configs) if (!item.enabled) throw new Error(item.reason);
  if (allowedOrigin && (!allowedOrigin.startsWith("https://") || new URL(allowedOrigin).origin !== allowedOrigin)) {
    throw new Error("TEMMO_UI_ORIGIN must be a single HTTPS origin without a trailing slash");
  }
  const clients = new Set<Json>();
  const hubs = new Map();
  const known = new Set();
  // Projects deleted in this process; they stay hidden until the next start.
  const removed = new Set();
  // Closed or deleted projects: hidden from the UI and silent in notifications.
  const hiddenProjects = () => new Set([...closedProjectNames(env), ...removed]);
  const projects = new Map();
  let pushTimer: NodeJS.Timeout | null = null;
  // Milliseconds the last flush took; a busy bus then cannot keep the event loop building snapshots.
  let pushCost = 0;
  let lastStartAt = 0;
  let closed = false;
  let landing: Landing = { running: false, receipts: [] };

  const start = launch === startSession ? startSession : async (cfg: Json, options: Json) =>
    isProjectPaused(cfg) ? { status: "failed", detail: PROJECT_PAUSED } : launch(cfg, options);

  function broadcast() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const started = Date.now();
      // Clients on the same view share one snapshot per flush: building it is the server's costliest step.
      const views = new Map<string, ReturnType<typeof snapshot>>();
      for (const client of clients) if (client.ready) push(client, views);
      pushCost = Date.now() - started;
    }, Math.max(PUSH_DELAY_MS, pushCost * PUSH_COST_FACTOR));
    pushTimer.unref?.();
  }
  const runTerminal = runTerminalUi({ env, hosted, broadcast, notify: (project, request) => notifier && buzzes(readAlertLevel(env), "question")
    && notifier.notify(project + ":" + request.id, notice({ project, kind: "approval", id: request.id, sender: request.session, tool: "run in terminal", text: request.reason, important: true })).catch(() => {}) });

  // Adds a project once; a hub new to this instance gets its listener, and push keeps its topics open.
  function addProject(item: Json) {
    if (projects.has(item.project) || closed) return false;
    // Projects on the same bus URL and token share one hub, hence one streaming subscription.
    const key = JSON.stringify([item.url, item.token]);
    if (!hubs.has(key)) {
      const hub = createHub(item, { keep: name => known.has(name),
        hold: (name, candidates, later) => [...projects.values()].some(project => project.topic === name) ? holdOpenPrompts(candidates, later) : [] });
      hubs.set(key, hub);
      hub.listen((name, events) => {
        for (const project of projects.values()) {
          if (project.hub !== hub) continue;
          if (name === project.status) latestStatuses(events, project.statuses);
          if (name === project.receipts) readReceipts(events, project.reads);
          // A first prompt names its thread before any set_identity (docs/threads.md "Naming").
          if (name === project.activity && events.some((event: Json) => activityItem(event)?.type === "prompt")) project.threads?.sync();
          if (notifier) notifyActions(project, name, events);
        }
        broadcast();
      });
    }
    const registry = join(item.stateDir, item.project, "registry");
    mkdirSync(registry, { recursive: true, mode: 0o700 });
    // A registry change may be a new session: it gets a thread at the next sync (docs/threads.md).
    let named: Json = null;
    // First prompts name a thread until its lead sets an activity line (docs/threads.md "Naming").
    const threads = hosted ? null : projectThreads(item, { env, broadcast, prompts: () => named ? firstPrompts(named) : new Map(), ...(threadClientOf ? { client: threadClientOf(item) } : {}) });
    const watcher = watch(registry, () => { threads?.sync(); broadcast(); });
    watcher.unref();
    threads?.sync();
    // Task edits from the CLI or an agent reach open streams through the backend's watch.
    const tasks = hosted ? null : tasksOf(item.project, env);
    const unwatchTasks = tasks ? tasks.watch(broadcast) : () => {};
    runTerminal.watch(item);
    const project = {
      cfg: item, hub: hubs.get(key), watcher, tasks, unwatchTasks, threads,
      operator: { ...item, peer: "operator", session: "" },
      topic: broadcastTopic(item.project), status: statusTopic(item.project), activity: activityTopic(item.project),
      receipts: receiptsTopic(item.project),
      inboxes: new Map(item.peers.map((peer: Json) => [peer, inboxTopic(item.project, peer)])),
      wakes: new Map(), statuses: new Map(), reads: new Map(), recipients: new Map(),
    };
    for (const name of [project.topic, project.status, project.activity, project.receipts, ...project.inboxes.values()]) known.add(name);
    projects.set(item.project, project);
    named = project;
    // Archive incoming events even while every browser tab is closed.
    const open = (name: Json) => project.hub.open(name, name === project.activity ? { tailBytes: ACTIVITY_TAIL_BYTES } : undefined).catch(() => {
      if (!closed) setTimeout(() => open(name), NOTIFY_RETRY_MS).unref?.();
    });
    for (const name of [project.topic, project.status, project.activity, project.receipts, ...project.inboxes.values()]) open(name);
    broadcast();
    return true;
  }
  for (const item of configs) addProject(item);
  const fallback = projects.values().next().value;

  // New approvals, choice cards, questions, and direct messages to the operator become one push each.
  function notifyActions(project: Json, topic: Json, added: Json) {
    const name = project.cfg.project;
    if (hiddenProjects().has(name)) return;
    const fresh = added.filter((event: Json) => Date.now() - event.time * 1000 < NOTIFY_RECENT_MS);
    // The phone alert level decides which pushes go out; the message itself stays in the chat.
    const send = (id: Json, fields: Json) => {
      if (!buzzes(readAlertLevel(env), fields.kind === "message" ? "direct" : "question")) return;
      (notifier as Push).notify(name + ":" + id, notice({ project: name, id, ...fields })).catch(() => {});
    };
    if (topic === project.topic) {
      const { ends, replies } = outcomes(project.hub.events(topic));
      for (const event of fresh) {
        const item = baseEntry(event);
        if (item?.kind === "Approval") {
          const { id, harness, tool, summary, questions, expiresAt, terminal } = item.approval;
          // A view-only card (AFK off) is answered at the terminal, so it sends no push.
          if (terminal || ends.has(id) || replies.has(id) || (expiresAt && expiresAt < Date.now())) continue;
          send(id, questions ? { kind: "choice", sender: item.sender, harness, text: questions[0].question, important: true }
            : { kind: "approval", sender: item.sender, harness, tool, text: summary, important: true });
        } else if (item?.kind === "CreatePr" && !ends.has(item.createPr.id)) {
          send(item.createPr.id, { kind: "approval", sender: item.sender, harness: item.createPr.harness, tool: "create_pr", text: item.createPr.note || "Open a pull request", important: true });
        } else if (item?.kind === "Question" && !replies.has(item.question) && !ends.has(item.question)) {
          const important = item.body.startsWith(IMPORTANT_PREFIX);
          send(item.question, { kind: "question", sender: item.sender, text: important ? item.body.slice(IMPORTANT_PREFIX.length) : item.body, important });
        }
      }
    } else if ([...project.inboxes.values()].includes(topic)) {
      for (const event of fresh) {
        const item = baseEntry(event);
        // A system message is temmo's own machinery, not the operator's words, so it sends no phone push.
        if (item?.kind === "Message" && item.to === "operator" && item.thread && item.from !== "operator" && !item.system) send(event.id, { kind: "message", sender: item.from, text: item.body });
      }
    }
  }

  function projectFor(name: Json) {
    if (name === undefined || name === null || name === "") return fallback;
    if (!projects.has(name)) reject(hosted ? 404 : 400, "Unknown project");
    return projects.get(name);
  }

  // @pattern in any chat starts a run of the saved pattern with the text after the tag as its task.
  async function routePatternMentions(project: Json, body: Json) {
    const { cfg } = project;
    const patterns = listPatterns(cfg, env);
    const notes = [];
    for (const name of mentionedTeams(body, Object.keys(patterns).filter((item) => !patterns[item].legacy))) {
      const task = teamTask(body, name);
      const started = await startRun(cfg, name, task, env, { start, models: await models(cfg.stateDir, env, { peers: cfg.peers }) }).catch((error) => ({ status: "failed", detail: error.message }));
      notes.push(`@${name} run ${started.id ?? ""} ${started.status}${started.detail ? ": " + started.detail : ""}`);
    }
    return notes;
  }

  async function routeTeamMentions(project: Json, body: Json, target: Json, by: string | undefined, thread?: Json) {
    const { cfg, operator } = project;
    const teams = listTeams(cfg, env);
    const notes = [];
    for (const name of mentionedTeams(body, Object.keys(teams))) {
      const members = teams[name];
      if (!members?.length) { notes.push(`@${name} unknown team`); continue; }
      const task = teamTask(body, name);
      const orch = formatTeamOrchestrator(name, members, task);
      const mentionedIn = target === "all" ? "all" : target;
      if (target === "all") {
        if (!startable(project).includes("claude")) {
          notes.push(`@${name} claude not available here`);
          await refuseStart(project, target, "@" + name, "claude is not available here");
        } else notes.push(`@${name}${await startFor(cfg, orch, { harness: "claude", system: true }, { project, target, tag: "@" + name }, thread)}`);
        continue;
      }
      if (target.includes("#")) {
        await sendMessage(operator, target, orch, { operatorThread: true, mentionedIn, forTeam: name, ...(by ? { by } : {}) });
        notes.push(`@${name} orchestrator notified`);
      } else notes.push(`@${name} needs a session or project chat`);
    }
    return notes;
  }

  // An @session gets the post in its direct chat; an @harness reaches its running sessions, or starts one with the post as prompt.
  // A thread id means the post came from a thread's composer: a started session joins that thread instead of opening a new one.
  async function routeMentions(project: Json, body: Json, target: Json, by: string | undefined, sentTo: Json, attachment: Json, broadcastId?: string, thread?: Json) {
    const { cfg, operator } = project;
    const teamNames = [...Object.keys(listTeams(cfg, env)), ...Object.keys(listPatterns(cfg, env))];
    const sessions = listSessions(cfg);
    // mentionOf names the broadcast, so a session that reads both takes the post once.
    const direct = (to: Json, forSubagent?: Json) => sendMessage(operator, to, body, { operatorThread: true, mentionedIn: target, attachment, ...(broadcastId ? { mentionOf: broadcastId } : {}), ...(by ? { by } : {}), ...(forSubagent ? { forSubagent } : {}) });
    const notes = attachment
      ? mentionedTeams(body, teamNames).map(name => "@" + name + " needs a text-only message to start")
      : [...(await routeTeamMentions(project, body, target, by, thread)), ...(await routePatternMentions(project, body))];
    for (const name of mentionedNames(body, cfg.peers, teamNames)) {
      if (name === target) continue;
      if (name.includes(":")) {
        if (attachment) { notes.push("@" + name + " needs a text-only message to start"); continue; }
        const [harness, model] = [name.slice(0, name.indexOf(":")), name.slice(name.indexOf(":") + 1)];
        if (!startable(project).includes(harness)) {
          notes.push("@" + name + " not available here");
          await refuseStart(project, target, "@" + name, `${harness} is not available here`);
        } else if (!(await models(cfg.stateDir, env, { peers: cfg.peers }) as Record<string, string[]>)[harness]?.includes(model)) {
          notes.push("@" + name + " unknown model");
          await refuseStart(project, target, "@" + name, `${harness} lists no model named ${model}`);
        } else notes.push("@" + name + await startFor(cfg, body, { harness, model }, { project, target, tag: "@" + name }, thread));
        continue;
      }
      if (name.includes("#")) {
        // @session/run goes to the session that owns the subagent run.
        const [address, run] = name.split("/");
        if (!run && sentTo.has(address)) continue;
        const session = sessions.find(item => item.id === address);
        if (!session) { notes.push("@" + name + " unknown"); continue; }
        await direct(address, run);
        // An idle session wakes on its tag, as it would on a direct message.
        const woke = session.online ? null : wakeAgent(project, address, session);
        notes.push("@" + name + (woke?.status === "waking" ? " sent, waking" : " sent"));
        continue;
      }
      const running = sessions.filter(item => item.peer === name && item.online && !sentTo.has(item.id));
      if (running.length) {
        for (const item of running) await direct(item.id);
        notes.push("@" + name + " sent to " + running.length + (running.length === 1 ? " session" : " sessions"));
        continue;
      }
      if (sessions.some(item => item.peer === name && sentTo.has(item.id))) continue;
      if (!startable(project).includes(name)) {
        notes.push("@" + name + " not available here");
        await refuseStart(project, target, "@" + name, `${name} is not available here`);
        continue;
      }
      notes.push("@" + name + (attachment ? " needs a text-only message to start" : await startFor(cfg, body, { harness: name }, { project, target, tag: "@" + name }, thread)));
    }
    return notes;
  }

  // Posts temmo's own system message in the chat the operator wrote in, so a refused tag start is visible there and not only
  // in the small per-message note. It rides the operator address as a system message (the same as a pattern-run failure notice).
  // In the project chat it is startOnly, so no running agent is woken by it. Best effort: a failed post leaves the note.
  async function refuseStart(project: Json, target: Json, tag: string, reason: Json) {
    const text = `${tag} did not start: ${reason}${/[.!]$/.test(reason) ? "" : "."}`;
    await postSystem(project, target, text, true);
  }

  async function postSystem(project: Json, target: Json, text: Json, startOnly = false) {
    const direct = typeof target === "string" && target.includes("#");
    const to = direct ? target : "all";
    await sendMessage(project.operator, to, text, { system: true, onPublished: project.hub.record, ...(direct ? { operatorThread: true } : startOnly ? { startOnly: true } : {}) }).catch(() => {});
  }

  // Starts a mention's session at the project's default start place (docs/configuration.md startPlace: OpenShell when
  // this project and harness offer it), one start per START_GAP_MS; returns the note after the tag. A tag posted inside
  // a thread runs in the thread's worktree and joins that thread, so it does not open a new one (docs/threads.md).
  // A refusal also posts a system message in the operator's chat (see refuseStart); so does a start that later ends on a usage limit.
  async function startFor(cfg: Json, body: Json, options: Json, report: Json, thread?: Json) {
    const refuse = async (note: Json, reason = note.replace(/^: /, "")) => {
      if (report) await refuseStart(report.project, report.target, report.tag, reason);
      return note;
    };
    if (isProjectPaused(cfg)) return refuse(": " + PROJECT_PAUSED, PROJECT_PAUSED + ". Resume new work to start it.");
    const checked = checkPrompt(body);
    if (checked.error) return refuse(": " + checked.error);
    // A tag posted in a thread runs in that thread's worktree and joins it; an unknown thread refuses the start.
    let inThread: Json = null;
    if (thread && report?.project?.threads) {
      inThread = await report.project.threads.startIn(thread).catch(() => null);
      if (!inThread) return refuse(": unknown thread", "the thread is unknown or belongs to another project");
    }
    const threadTree = inThread?.worktree && inThread.worktree !== taskRoot(report.project) ? inThread.worktree : "";
    // The place a tag start takes: the configured default place (OpenShell unless defaults.json names another), never a
    // hardcoded folder. In a thread it runs on the thread's worktree: in OpenShell there, else on the host.
    const preferred = defaultStartPlace(startPlaces(report.project), options.harness, env);
    const where = threadTree && preferred !== "openshell" ? "worktree" : preferred;
    if (Date.now() - lastStartAt < START_GAP_MS) return refuse(": wait 10 seconds between starts", "wait 10 seconds between starts");
    lastStartAt = Date.now();
    // pi has no CLI start argv: it runs as a runner-owned rpc session (runner/adapters/pi.ts), so its tag start goes to
    // the runner. An OpenShell start with no configured shared sandbox is runner-owned too, as in the composer start, and
    // so is an OpenShell start on a thread's worktree, which the shared sandbox cannot mount.
    if (options.harness === "pi" || (where === "openshell" && (!openshellRunner(env) || threadTree))) {
      const placed = threadTree ? { place: where === "openshell" ? "openshell" : "worktree", worktreePath: threadTree } : { place: where };
      const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
        .start({ project: cfg.project, harness: options.harness, prompt: checked.text, ...placed, system: options.system === true, ...(options.model ? { model: options.model } : {}) })
        .catch(() => null);
      if (result?.status === 202) return " queued: " + result.body.detail;
      if (!result || result.status !== 201) return refuse(": " + (result?.body?.error || "the session runner is unavailable"));
      if (inThread) await report.project.threads?.claim(result.body.session, { thread: inThread, prompt: checked.text });
      return " starting a new session";
    }
    // A tag start runs unattended, like a spawned member: Claude on the host takes auto unless defaults.json names a
    // claudePermissionMode; in OpenShell startSession runs it with bypassPermissions.
    const unattended = options.harness === "claude" && where !== "openshell" && autoDefaults(env)?.claudePermissionMode === undefined ? { claudePermission: "auto" } : {};
    const taggedStart = { ...options, ...unattended, prompt: checked.text, env, ...(threadTree ? { place: "folder", origin: threadTree } : { place: where }) };
    // Only the real launcher reports how its process ended; a replacement launcher keeps the options it always got.
    const watching = launch === startSession && Boolean(report);
    let finish!: (log: string) => void;
    const exited = new Promise<string>(resolve => { finish = resolve; });
    if (watching) taggedStart.onEnd = ({ log }: { log: string }) => finish(log);
    const result = launch === startSession
      ? await startSession(cfg, { ...taggedStart, requireRunCode: true })
      : await start(cfg, taggedStart);
    if (result.status === "failed") return refuse(" start failed: " + result.detail, "start failed: " + result.detail);
    if (inThread) await report.project.threads?.claim((result as Json).session, { thread: inThread, prompt: checked.text });
    if (watching) {
      void exited.then(log => {
        const notice = limitEndNotice({ tag: report.tag, harness: options.harness, model: options.model, log });
        return notice ? postSystem(report.project, report.target, notice, true) : undefined;
      });
    }
    return " starting a new session";
  }

  function inboxOf(project: Json, peer: Json) {
    return project.inboxes.get(peer) || inboxTopic(project.cfg.project, peer);
  }

  function wakeAgent(project: Json, target: Json, session: Json) {
    if (hosted) return { status: "unsupported", detail: "The agent will receive this on its next poll." };
    const { wakes, cfg, statuses } = project;
    if (!session) return { status: "unsupported", detail: "This agent must register its local session before it can be woken." };
    // A runner-held harness that exited or went silent: the message waits behind a restart the operator is offered.
    const down = runnerHeld(cfg, target) ? downReason(ownedRecord(cfg, target)) : "";
    if (down) return { status: "offline", detail: `${down}; restart it to deliver the message`, restart: true };
    // A running session needs no wake; receipts show when it reads the message.
    if (session.online || runnerHeld(cfg, target) || statusOnline(statuses.get(target))) return { status: "online" };
    if (wakes.get(target)?.status !== "waking") {
      // at lets the UI drop the banner once the session reports after the wake began (visibleWake).
      const at = Date.now();
      wakes.set(target, { status: "waking", detail: "Waking the selected session.", at });
      void Promise.resolve().then(() => control("wake", session, { cfg })).then(
        result => wakes.set(target, { ...result, at }),
        () => wakes.set(target, { status: "failed", detail: "The session could not be woken.", at }),
      ).finally(broadcast);
    }
    return wakes.get(target);
  }

  // Latest msg time (ms) per sender address and per harness, from hub history already in memory.
  function lastMessages(project: Json) {
    const last = new Map();
    const note = (key: Json, at: Json) => { if (at > (last.get(key) || 0)) last.set(key, at); };
    for (const name of [project.topic, ...project.inboxes.values()]) {
      for (const event of project.hub.events(name)) {
        const envelope = parseEnvelope(event.message);
        if (envelope?.kind !== "msg" || !isValidName(envelope.from) || envelope.from === "operator") continue;
        const at = event.time * 1000;
        note(envelope.from, at);
        if (typeof envelope.session === "string" && SESSION_LABEL.test(envelope.session)) note(`${envelope.from}#${envelope.session}`, at);
      }
    }
    return last;
  }

  function agents(project: Json, last: Json) {
    const { cfg, statuses, wakes } = project;
    const allowed = (peer: Json) => peer !== "operator" && (!cfg.peers.length || cfg.peers.includes(peer));
    const found = new Map();
    for (const [id, at] of last) {
      const [peer, session] = id.split("#");
      if (session && allowed(peer)) found.set(id, { id, peer, session, seenAt: at, online: false });
    }
    for (const [id, state] of statuses) {
      const [peer, session] = id.split("#");
      if (!session || !allowed(peer)) continue;
      const seenAt = Date.parse(state.ts) || 0;
      found.set(id, { id, peer, session, seenAt, online: statusOnline(state), ...(state.parent ? { parent: state.parent } : {}) });
    }
    // Hooks refresh seenAt on every event; minute resolution keeps snapshot pushes to one per agent per minute.
    let root = "";
    try { root = projectRoot(cfg.project, env); } catch { /* no registered root */ }
    for (const { id, peer, session, online, offlineReason, seenAt, parent, cwd, name, identityName, activity, sandbox, model, runningJobs } of listSessions(cfg)) {
      const where = sessionPlace({ cwd, sandbox }, root);
      const started = typeof parent === "string" && PARENT.test(parent) ? parent : found.get(id)?.parent;
      found.set(id, {
        id, peer, session, online, seenAt, ...(runningJobs ? { runningJobs } : {}), activeAt: Math.floor((seenAt || 0) / 60_000) * 60_000, registered: true, ...(started ? { parent: started } : {}),
        ...(typeof cwd === "string" && isAbsolute(cwd) ? { folder: cleanText(basename(cwd), ACTIVITY_NAME_MAX) } : {}),
        // An offline session whose worktree was deleted has nothing to resume, so its card is dropped.
        ...(worktreeGone({ cwd, online: online || Boolean(runningJobs), sandbox }, root) ? { gone: true } : {}),
        ...(cleanName(name) ? { name: cleanName(name) } : {}),
        // The name set_identity chose, which the sidebar lists as an agent (PM first), with its activity line.
        ...(cleanName(identityName) ? { identityName: cleanName(identityName) } : {}),
        ...(cleanName(identityName) && typeof activity === "string" && activity.trim() ? { activity: cleanText(activity, ACTIVITY_NAME_MAX) } : {}),
        ...(where ? { where: cleanText(where, ACTIVITY_NAME_MAX) } : {}),
        ...(typeof model === "string" && model ? { model: cleanText(model, ACTIVITY_NAME_MAX) } : {}),
        ...(offlineReason ? { offlineReason: cleanText(offlineReason, ACTIVITY_NAME_MAX) } : {}),
      });
    }
    const prompts = firstPrompts(project);
    for (const [id, data] of found) {
      if (cfg.owner) data.owner = cfg.owner;
      data.lastMessageAt = last.get(id) || 0;
      // Without a harness name: the folder and the first prompt's words, from activity in memory.
      if (!data.name) {
        const name = fallbackName(data.folder || "", prompts.get(id));
        if (name) {
          data.name = name;
          data.generatedName = true;
        }
      }
      const wake = visibleWake(wakes.get(id), { ...data, statusAt: Date.parse(statuses.get(id)?.ts) || 0 });
      if (wake) data.wake = wake;
    }
    return [...found.values()].sort((a, b) => b.lastMessageAt - a.lastMessageAt || b.seenAt - a.seenAt || a.id.localeCompare(b.id));
  }

  // First prompt per session in activity history held in memory.
  function firstPrompts(project: Json) {
    const first = new Map();
    for (const event of project.hub.events(project.activity)) {
      const item = activityItem(event);
      if (item?.type === "prompt" && item.input && !first.has(item.agent)) first.set(item.agent, item.input);
    }
    return first;
  }

  // The latest time each sender posted a message: its replies to the operator and its broadcasts. An agent's replies sit in
  // its own peer inbox, so the project topic and every peer inbox cover them. A prompt answered in the terminal leaves no
  // reply on the bus, but the agent that asked posts again once it moves on.
  function latestPosts(project: Json) {
    const latest = new Map<string, number>();
    const topics = new Set([project.topic, ...project.inboxes.values()]);
    for (const topic of topics) {
      for (const item of entries(project.hub.events, topic, (e: Json) => e.kind === "Message")) {
        if (item.time > (latest.get(item.from) ?? 0)) latest.set(item.from, item.time);
      }
    }
    return latest;
  }

  // The project channel's events with the open prompts the hub held from before its window, oldest first.
  function channel(project: Json) {
    const held = project.hub.held(project.topic);
    return held.length ? [...held, ...project.hub.events(project.topic)] : project.hub.events(project.topic);
  }

  // Open approvals and unanswered questions per sender address, as chat entries the cards render. relevant(item) keeps an
  // ended session's open ask_question listed while the work it asked about goes on (an open task).
  function pendingBySender(project: Json, list: Json, persistent = false, relevant: (item: Json) => boolean = () => false) {
    const { ends, replies } = outcomes(channel(project));
    const online = new Set(list.filter((agent: Json) => agent.online).map((agent: Json) => agent.id));
    const liveMode = projectModeReader(project);
    let posts: Map<string, number> | undefined;
    // An ask_question the asker still lists as open (lib/questions.ts) waits on the phone alone, whatever the asker posts meanwhile.
    const stillAsked = (item: Json, id: string) => {
      const [peer, session] = String(item.from).split("#");
      if (!session || (ownedRecord(project.cfg, item.from)?.status === "ended" && !relevant(item))) return false;
      return openQuestions({ stateDir: project.cfg.stateDir, project: project.cfg.project, peer, session } as Cfg).some(q => q.id === id);
    };
    // The sender posted after this prompt: it moved on, so the prompt was answered elsewhere (its terminal).
    const movedOn = (item: Json) => ((posts ??= latestPosts(project)).get(item.from) ?? 0) > item.time
      && !stillAsked(item, item.question ?? item.approval?.id);
    const out = new Map();
    const add = (sender: string, item: Json) => { if (!out.has(sender)) out.set(sender, []); out.get(sender).push(item); };
    for (const item of entries(() => channel(project), project.topic, (e: Json) => e.kind === "Approval" || e.kind === "Question")) {
      if (item.kind === "Approval") {
        const approval = withModeControl(project.cfg, item.from, approvalState(liveMode, item.approval, ends, replies));
        if (approval.state !== "pending" || (approval.expiresAt && approval.expiresAt < Date.now()) || movedOn(item)) continue;
        // A view-only terminal approval is answered in the terminal, so it does not wait on the operator.
        add(item.from, { ...item, project: project.cfg.project, approval, blocking: approval.terminal !== true, expiresAt: approval.expiresAt });
      } else if (item.question && !replies.has(item.question) && !ends.has(item.question) && !movedOn(item) && (persistent || online.has(item.from) || Date.now() - item.time * 1000 < ONLINE_MS)) {
        add(item.from, { ...item, project: project.cfg.project, blocking: IMPORTANT.test(item.body) });
      }
    }
    return out;
  }

  function projectDecisions(project: Json, runs: Json, list: Json) {
    const { tasks } = taskBoard(project.tasks, list, runs, project.tasks ? listOwned(project.cfg) : []);
    const agentsById = new Map<string, Json>(list.map((agent: Json) => [agent.id, agent]));
    const decisions = new Map();
    // The task a decision is about: one its text tags, its run's task, else the asker's only open task.
    function taskOf(item: Json, run: Json) {
      const tags = taskTags(item.body || "").map(match => match[2]);
      const owned = tasks.filter(task => task.owner === item.from && task.status !== "done");
      return tasks.find(task => tags.includes(task.id) || (run && (task.run === run.id || task.id === run.task)))
        ?? (owned.length === 1 ? owned[0] : null);
    }
    const runOf = (from: Json) => runs.find((run: Json) => Object.values(run.instances ?? {}).flat().includes(from)
      || Object.values(run.sessions ?? {}).includes(from));
    function add(key: Json, item: Json, run: Json) {
      const task = taskOf(item, run);
      // A done task closes the decisions asked about it.
      if (task?.status === "done") return;
      decisions.set(key, { ...item, key, project: project.cfg.project, agentName: agentsById.get(item.from)?.name,
        ...(run ? { run: run.id } : {}),
        ...(task ? { task: { id: task.id, title: task.title, priority: priorityOf(task) } } : {}) });
    }
    const openTask = (item: Json) => { const task = taskOf(item, runOf(item.from)); return Boolean(task) && task.status !== "done"; };
    for (const items of pendingBySender(project, [], true, openTask).values()) {
      for (const item of items) {
        if (item.approval?.terminal || (hosted && item.approval?.tool === LIMIT_TOOL)) continue;
        add(item.question ?? item.approval.id, item, runOf(item.from));
      }
    }
    if (!hosted) for (const run of runs) {
      if (run.status !== "suspended" || !run.suspension) continue;
      const { suspension } = run;
      add(suspension.id, { kind: "Suspension", suspension, from: suspension.caller || run.sessions?.[suspension.from] || suspension.from,
        time: (suspension.at ?? run.startedAt) / 1000 }, run);
    }
    return [...decisions.values()];
  }

  // Task questions waiting on the operator, as Decision inbox items; the task board links to them.
  function projectTaskQuestions(project: Json, runs: Json, list: Json) {
    if (!project.tasks) return [];
    const { tasks } = taskBoard(project.tasks, list, runs, listOwned(project.cfg));
    return tasks.filter(task => task.question && !task.question.answer && task.status !== "done").map(task => ({
      kind: "TaskQuestion", key: "task:" + task.id, project: project.cfg.project, from: String(task.question.by || ""),
      time: (task.question.at || task.updated || 0) / 1000, body: task.question.text, taskRow: task,
      task: { id: task.id, title: task.title, priority: priorityOf(task) },
    }));
  }

  // Agents' milestone posts on the project chat (send_to_all progress=true; older posts are to=all fyi notes), each with its
  // thread, newest first: posts share whole-second stamps, so arrival order breaks ties.
  function progressPosts(project: Json) {
    const threads = project.threads?.list() || [];
    return project.hub.events(project.topic).flatMap((event: Json) => {
      const envelope = parseEnvelope(event.message);
      if (envelope?.kind !== "msg" || envelope.to !== "all" || envelope.system === true || envelope.from === "operator") return [];
      if (envelope.progress !== true && (envelope.priority !== "fyi" || envelope.replyTo)) return [];
      const item = entry(event);
      if (item?.kind !== "Message") return [];
      const thread = threads.find((row: Json) => (row.sessions || []).includes(item.from));
      return [{ id: item.id, time: item.time, from: item.from, body: item.body, project: project.cfg.project,
        ...(thread ? { thread: { id: thread.id, title: thread.title } } : {}) }];
    }).reverse();
  }

  // Addresses of the project's sessions in list that wait on the operator (sessionState "waiting").
  function waitingIds(project: Json, list: Json) {
    const pending = pendingBySender(project, list);
    // A run request still waiting for its click puts its session in Needs you, as an approval or a question does.
    const asking = !hosted && runInTerminalEnabled(env) ? runWaitingSessions(project.cfg.stateDir, project.cfg.project) : new Set<string>();
    return new Set(list.filter((agent: Json) => waitingOn(pending.get(agent.id), Date.now()) || asking.has(agent.id)).map((agent: Json) => agent.id));
  }

  // Sessions that still have a place to run: an offline one whose worktree was deleted is left out of cards and counts.
  function placed(list: Json) {
    return list.filter((agent: Json) => !agent.gone);
  }

  // Home and Sessions cards: each session's facts for sessionState(), its last action and running subagents.
  function sessionCards(project: Json, list: Json, mode: Json) {
    const { cfg, statuses } = project;
    const shown = placed(list);
    const rows = groupSubagents(activityRows(activityList(project)));
    const latest = new Map();
    const lastAction = new Map();
    const runs = new Map();
    for (const row of rows) {
      latest.set(row.agent, row);
      if (row.type === "subagent") {
        if (!row.done) { if (!runs.has(row.agent)) runs.set(row.agent, []); runs.get(row.agent).push(row); }
        if (row.last) lastAction.set(row.agent, { tool: row.last.tool, summary: row.last.summary, time: row.last.time, subagent: row.kind || "agent" });
      } else if (row.tool && (row.type === "tool_call" || row.type === "tool_result" || row.type === "error")) {
        lastAction.set(row.agent, { tool: row.tool, summary: summarize(row.input).slice(0, 160), time: row.time });
      }
    }
    const pending = pendingBySender(project, list);
    const membership = rolesByAddress(listRuns(cfg));
    const turns = turnStarts(rows);
    return shown.map((agent: Json) => {
      const row = latest.get(agent.id);
      const lastAt = row ? Math.max(row.time, ...(row.rows || []).map((r: Json) => r.time)) * 1000 : 0;
      const open = row && row.type === "tool_call" && !row.result;
      // Unfinished runs; the browser counts only those with a row in the last 2 min (runState).
      const subagents = (runs.get(agent.id) || []).map((run: Json) => ({ id: run.id, agent: run.agent, run: run.run, kind: run.kind, model: run.model, description: run.description, steps: run.steps, time: run.time, lastTime: run.lastTime, last: run.last, open: run.open }));
      return {
        ...agent, project: cfg.project, harness: peerOf(agent.id), online: shownOnline(agent), lastActivityAt: lastAt, ...(open ? { openCallAt: lastAt } : {}), ...(turns.has(agent.id) ? { turnStartAt: turns.get(agent.id) } : {}),
        // Only the Stop hook's own "hold" status marks a hold; an ordinary turn end publishes "stop".
        afkHold: mode !== "off" && statuses.get(agent.id)?.event === "hold" && row?.type === "stop",
        ...(lastAction.has(agent.id) ? { lastAction: lastAction.get(agent.id) } : {}), subagents, pending: pending.get(agent.id) || [],
        ...(membership.get(agent.id) ? { team: membership.get(agent.id)?.team, role: membership.get(agent.id)?.role } : {}),
        ...cardContext(cfg, agent),
      };
    });
  }

  /** Each session's finished subagent runs, newest first and capped, for the sidebar; gone sessions keep theirs. */
  function finishedRuns(project: Json): Map<string, Json[]> {
    const done = new Map<string, Json[]>();
    for (const run of groupSubagents(activityRows(activityList(project)))) {
      if (run.type !== "subagent" || !run.done) continue;
      if (!done.has(run.agent)) done.set(run.agent, []);
      done.get(run.agent)?.push({ id: run.id, agent: run.agent, run: run.run, kind: run.kind, description: run.description, steps: run.steps, time: run.time, lastTime: run.lastTime, done: true });
    }
    for (const [agent, runs] of done) done.set(agent, runs.reverse().slice(0, FINISHED_RUNS));
    return done;
  }

  function harnesses(project: Json, list: Json, last: Json) {
    const names = project.cfg.peers.length ? project.cfg.peers : [...new Set(list.map((agent: Json) => agent.peer))].sort();
    return names.map((id: Json) => {
      const sessions = list.filter((agent: Json) => agent.peer === id);
      return { id, lastMessageAt: last.get(id) || 0, activeAt: Math.max(0, ...sessions.map((agent: Json) => agent.activeAt || 0)), sessions: sessions.length, online: sessions.filter((agent: Json) => agent.online).length };
    });
  }

  // Ticks for an operator message: read when every recipient read it, delivered when one was online then or since.
  function receiptOf(project: Json, item: Json, list: Json, reads: Json) {
    // A start-only post has no recipient to wait on: its tag starts a session with no inbox position for it.
    if (item.startOnly) return "";
    const at = item.time * 1000;
    const [peer, session] = item.to.split("#");
    const targets = list.filter((agent: Json) => agent.session && (peer === "all" || agent.peer === peer) && (!session || agent.session === session));
    // Sessions online when the UI first saw the message; history older than ONLINE_MS has no such snapshot.
    if (!project.recipients.has(item.id)) {
      project.recipients.set(item.id, new Set(Date.now() - at < ONLINE_MS ? targets.filter((agent: Json) => agent.online).map((agent: Json) => agent.id) : []));
      for (const id of project.recipients.keys()) { if (project.recipients.size <= RECIPIENTS_MAX) break; project.recipients.delete(id); }
    }
    const online = project.recipients.get(item.id);
    const read = reads.get(item.id) || new Set();
    // Only a hook's read receipt moves a tick: being online says nothing about whether the agent has the message.
    if (session) return read.has(item.to) ? "read" : "sent";
    // A broadcast waits only for sessions online at send time; without any, for the sessions that read it.
    const waiting = online.size ? [...online] : [...read];
    if (waiting.length && waiting.every(id => read.has(id))) return "read";
    return read.size ? "delivered" : "sent";
  }

  function entries(events: Json, name: Json, keep: Json) {
    return events(name).map(entry).filter((item: Json) => item && keep(item));
  }

  // Operator answers to questions and approvals on the project topic, each linked to the ask it answers (replyTo).
  function answersOf(events: Json, topic: Json) {
    const asks = new Map();
    for (const item of topic) {
      if (item.kind === "Question") asks.set(item.question, { asker: item.from });
      if (item.kind === "Approval") asks.set(item.approval.id, { asker: item.from, approval: item.approval });
    }
    return events.flatMap((event: Json) => {
      const reply = readReply(event);
      const ask = reply && !reply.skipped && asks.get(reply.id);
      if (!ask) return [];
      const decision = ask.approval ? replyDecision(ask.approval, reply.answer) : null;
      return [{ id: event.id, time: event.time, asker: ask.asker, question: reply.id, body: answerText(decision, reply.answer), by: replyBy(event) }];
    });
  }

  function queueEntry(item: Json) {
    if (item.kind !== "Message" || item.from !== "operator" || !item.thread || typeof item.to !== "string") return false;
    const [peer, session, ...extra] = item.to.split("#");
    return isValidName(peer) && typeof session === "string" && SESSION_LABEL.test(session) && !extra.length;
  }

  // Zoom by sender: the whole project, one harness, or one session's direct thread.
  function messages(project: Json, { harness, session }: { harness: string; session: string }, agentList: Json, { events = project.hub.events, archived = false } = {}) {
    const reads = archived ? readReceipts(events(project.receipts), new Map(), Infinity) : project.reads;
    const activity = (session?: Json) => activityList(project, session, events);
    const sharedEvents = events(project.topic);
    const topic = sharedEvents.map(entry).filter(Boolean);
    const answers = answersOf(sharedEvents, topic);
    const answered = new Set(answers.map((answer: Json) => answer.question));
    // An answer shows as an operator message, so the bus Reply entry it came from goes.
    const shared = topic.filter((item: Json) => !(item.kind === "Reply" && answered.has(item.question)));
    const states = new Map();
    const local = new Set(agentList.filter((agent: Json) => agent.registered).map((agent: Json) => agent.id));
    let registry: Map<string, Json> | undefined;
    const idle = new Map<string, boolean>();
    // A queued message to an idle host Claude session that no push reaches waits for its next terminal turn.
    const stuck = (to: string): boolean => {
      if (!idle.has(to)) {
        registry ??= new Map(listSessions(project.cfg).map((s: Json) => [s.id, s]));
        idle.set(to, !runnerHeld(project.cfg, to) && idleUnreachable(registry.get(to), { env, cfg: project.cfg }));
      }
      return idle.get(to) as boolean;
    };
    const withQueue = (items: Json) => items.map((item: Json) => {
      if (!queueEntry(item)) return item;
      if (!states.has(item.to)) {
        const [peer, session] = item.to.split("#");
        states.set(item.to, readState(statePath({ ...project.cfg, peer, session })));
      }
      const state = states.get(item.to);
      const current = queuedMessage(item, state);
      if (!current) return { ...item, ...state.queue[item.id], queueStatus: "Canceled" };
      const claimed = state.seen.includes(item.id);
      const read = reads.get(item.id)?.has(item.to);
      if (!archived && local.has(item.to) && !claimed && !read) return { ...current, queued: true, ...(stuck(item.to) ? { idleUnread: true } : {}) };
      return claimed && !read ? { ...current, queueStatus: "Claimed for delivery" } : current;
    });
    let list;
    if (session) {
      // A system message rides the operator's address, so it belongs in the operator's thread with that session.
      const fromOperator = (item: Json) => item.from === "operator" || item.system === true;
      // A session's chat is its direct messages with the operator. A thread post, and the copy a listening session got of one, belong to the thread view.
      const thread = (item: Json) => item.thread && !item.channelOf && ((fromOperator(item) && item.to === session) || (item.from === session && item.to === "operator"));
      const inbox = entries(events, inboxOf(project, peerOf(session)), () => true);
      const sent = withQueue(inbox);
      list = [...sent.filter(thread), ...terminalPrompts(activity(session), [...topic, ...sent]),
        ...shared.filter((item: Json) => item.from === session).map((item: Json) => ({ ...item, scope: "all" })),
        ...answers.filter((answer: Json) => answer.asker === session).map(answerMessage)];
    } else if (harness) {
      const related = (item: Json) => peerOf(item.from) === harness || peerOf(item.to) === harness || mentions(item.body, harness);
      list = [...shared.filter(related).map((item: Json) => ({ ...item, scope: "all" })),
        ...withQueue(entries(events, inboxOf(project, harness), (item: Json) => item.kind === "Message"))];
    } else {
      const peers = new Set([...project.inboxes.keys(), ...activity().map((item: Json) => peerOf(item.agent))]);
      const inbox = [...peers].flatMap(peer => entries(events, inboxOf(project, peer), () => true));
      const sent = [...topic, ...withQueue(inbox)];
      // Inbox direct sends stay in session threads; they only suppress terminal echoes here.
      // An agent's answer to a project-chat @mention (mentionedIn "all") also shows here, quoting the post it answers.
      const mentions = new Map(inbox.filter(item => item.from === "operator" && item.mentionedIn === "all").map(item => [item.id, item]));
      // Only the mention's addressee answers it here; a reply from another session stays out.
      const mentionReplies = inbox.filter(item => item.thread && item.to === "operator" && mentions.has(item.replyOf) && item.from === mentions.get(item.replyOf).to)
        .map(item => ({ ...item, quote: { id: item.replyOf, sender: "operator", body: String(mentions.get(item.replyOf).body || "").slice(0, QUOTE_MAX) } }));
      list = [...shared, ...mentionReplies, ...answers.map(answerMessage), ...terminalPrompts(activity(), sent)];
    }
    const { ends, endMeta, replies, senders } = outcomes(sharedEvents);
    // A reply carries its replied message's sender and opening text, even when that message is off the page.
    const byId = new Map(list.map(item => [item.id, item]));
    // A reply to a session's final text names that text's activity row; the rows are read only when a reply needs one.
    let texts: Map<string, Json> | undefined;
    const said = (id: string) => (texts ??= new Map(activity(session).filter((row: Json) => row.type === "text").map((row: Json) => [row.id, row]))).get(id);
    const quoted = (item: Json) => {
      const message = item.replyOf && byId.get(item.replyOf);
      const row = !message && item.replyOf && said(item.replyOf);
      const original = message || (row && { id: row.id, sender: row.agent, body: row.output });
      if (original) return { ...item, quote: { id: original.id, sender: original.sender || original.from, body: String(original.body || "").slice(0, QUOTE_MAX) } };
      // An operator reply sent as quoted text (an unlinkable id) shows the same card, with nothing to link to.
      const split = item.kind === "Message" && item.from === "operator" && !item.quote ? splitQuotedReply(item.body) : null;
      return split ? { ...item, body: split.body, quote: { id: "", sender: split.quote.sender, body: split.quote.body.slice(0, QUOTE_MAX) } } : item;
    };
    const sorted = list.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    const recent = new Set(sorted.slice(-MAX_MESSAGES));
    const liveMode = projectModeReader(project);
    return sorted.filter(item => archived || recent.has(item) || (session && item.queued))
      .map(item => {
        if (item.kind === "Approval") return { ...item, approval: withModeControl(project.cfg, item.from, approvalState(liveMode, item.approval, ends, replies, senders)) };
        // A PR request's card shows its outcome once closed: created (with the url), dismissed, or the failure.
        if (item.kind === "CreatePr") {
          const end = endMeta.get(item.createPr.id);
          if (!end) return item;
          return { ...item, createPr: { ...item.createPr, state: ends.get(item.createPr.id), ...(end.url ? { url: end.url } : {}), ...(end.why ? { why: end.why } : {}) } };
        }
        if (item.kind === "Question" && replies.has(item.question)) {
          const by = senders.get(item.question)[0];
          return { ...item, answer: replies.get(item.question)[0], ...(by ? { answeredBy: by } : {}) };
        }
        if (item.kind === "Question" && ends.get(item.question) === "skipped") return { ...item, skipped: true };
        const stated = item.from === "operator" && item.kind === "Message" && item.to && !item.terminal && !item.replyTo ? { ...item, receipt: receiptOf(project, item, agentList, reads) } : item;
        return quoted(stated);
      });
  }

  // The thread view's feed (docs/threads.md "Thread view"): the thread's channel posts, oldest first, in the chat
  // message shape; the thread itself is the addressee, so rows read like the session chat's.
  function threadPosts(project: Json, id: string, agentList: Json): Json[] {
    const posts = project.hub.events(threadTopic(project.cfg.project, id))
      .map(entry).filter((item: Json) => item?.kind === "Message")
      .map((item: Json) => ({ ...item, to: "all" }));
    // Agents answer the operator directly, so each thread session's chat joins the feed; a channel post's per-recipient copies stay out.
    const sessions: string[] = project.threads?.list()?.find((thread: Json) => thread.id === id)?.sessions || [];
    const direct = sessions.flatMap(session => messages(project, { harness: peerOf(session), session }, agentList))
      .filter((item: Json) => !item.channelOf && !item.queued);
    const seen = new Set();
    return [...posts, ...direct].filter((item: Json) => !seen.has(item.id) && seen.add(item.id))
      .sort((a: Json, b: Json) => a.time - b.time || String(a.id).localeCompare(String(b.id)));
  }


  // Show system prompts and typed prompts in chat, with typed echoes removed.
  function terminalPrompts(activity: Json, sent: Json) {
    const prompts = activity.filter((item: Json) => item.type === "prompt" && item.input && (item.system || operatorPrompt(item.input)));
    return terminalMessages(prompts, sent);
  }

  // pending, sent (answered, the hook has not read it yet), or the end reason; with the decision or answers that applied.
  // A terminal card also carries the live mode, so its hint never says AFK is off once the operator is back away.
  function approvalState(projectMode: Json, approval: Json, ends: Json, replies: Json, senders = new Map()) {
    const decisions = (replies.get(approval.id) || []).map((answer: Json) => replyDecision(approval, answer));
    const at = decisions.findIndex(Boolean);
    const decision = decisions[at];
    const by = senders.get(approval.id)?.[at];
    const state = ends.get(approval.id) || (decision ? "sent" : "pending");
    return {
      ...approval, state,
      ...(approval.terminal ? { mode: projectMode() } : {}),
      ...(decision ? { decision: decision.behavior, ...(decision.answers ? { answers: decision.answers } : {}), ...(by ? { by } : {}) } : {}),
    };
  }

  // The project's latest operator mode, read once per snapshot and shared by every card that needs it.
  function projectModeReader(project: Json) {
    let mode;
    return () => (mode ??= latestMode(project.hub.events(project.topic)).mode);
  }

  function findApproval(project: Json, id: Json) {
    if (typeof id !== "string" || !APPROVAL_ID.test(id)) reject(400, "Invalid approval");
    const events = channel(project);
    const item = events.map(entry).find((e: Json) => e?.kind === "Approval" && e.approval.id === id);
    if (!item) reject(404, "Unknown approval");
    if (item.approval.terminal) reject(409, "Answer this in the terminal");
    const { ends } = outcomes(events);
    if (ends.has(id) || (item.approval.expiresAt && item.approval.expiresAt < Date.now())) reject(409, "This request has closed");
    return item.approval;
  }

  // Publishes an allow/deny decision, or the answers to a choice, as the reply the hook waits on.
  async function answerApproval(project: Json, id: Json, { decision, answers }: { decision?: string; answers?: Json }, by: string | undefined) {
    const approval = findApproval(project, id);
    let answer;
    if (approval.questions) {
      if (!answers || typeof answers !== "object" || Array.isArray(answers)) reject(400, "Answer every question");
      answer = JSON.stringify(answers);
      if (answer.length > ANSWER_MAX_CHARS || !parseChoice(approval.questions, answer)) reject(400, "Answer every question");
    } else {
      // "always" allows the tool kind for the rest of a runner-owned Cursor session (lib/approvals.ts replyDecision).
      if (!["allow", "always", "deny"].includes(decision as string)) reject(400, "Decision must be allow, always or deny");
      if (decision === "always" && !(approval.owned && approval.harness === "cursor")) reject(400, "Always is offered only for runner-owned Cursor sessions");
      answer = decision;
    }
    if (approval.tool === LIMIT_TOOL) return answerLimit(project, approval, answer);
    if (approval.tool === SANDBOX_CHANGE_TOOL) return answerSandboxChange(project, id, decision, by);
    if (approval.signed) return answerSigned(project, approval, answer, by);
    await publishDecision(project, id, `reply ${id} ${answer}`, by, value => replyDecision(approval, value));
    return { sent: true, status: approval.questions ? "Answer sent" : decision === "allow" ? "Allow sent" : decision === "always" ? "Allow for this session sent" : "Deny sent" };
  }

  // The Create PR card's tap (lib/pr-card.ts): the thread is resolved from the requester's session address, never from
  // anything the agent claimed, then the host opens the PR exactly like the thread's Diff tab does. The outcome closes
  // the card and posts to the channel, where the requesting agent can read it.
  async function openPrRequest(project: Json, { id, decision }: { id: string; decision: string }, by: string | undefined) {
    if (hosted) reject(403, "Pull requests are opened on the host machine");
    const events = project.hub.events(project.topic);
    const item = events.map(entry).find((e: Json) => e?.kind === "CreatePr" && e.createPr.id === id);
    if (!item) reject(404, "Unknown PR request");
    if (outcomes(events).ends.has(id)) reject(409, "This request has closed");
    const close = (reason: string, extra: Json = {}) =>
      publish(project.cfg, project.topic, approvalEnd(project.operator, id, reason, extra), { title: "PR request", priority: 1, onPublished: project.hub.record });
    if (decision === "dismiss") {
      await close("skipped");
      return { status: "Dismissed" };
    }
    // The thread may have gained its branch after the card was published, so read a fresh record before opening.
    await project.threads?.refresh?.();
    const thread = project.threads?.list?.().find((t: Json) => t.sessions?.includes(item.sender));
    if (!thread) {
      await close("cancelled", { why: "this session belongs to no thread" });
      return { status: "Refused", why: "this session belongs to no thread" };
    }
    if (!thread.branch || !thread.worktree) {
      await close("cancelled", { why: "the thread has no branch to open a PR from" });
      return { status: "Refused", why: "the thread has no branch to open a PR from" };
    }
    try {
      const opened = await land.open(thread.branch, thread.worktree, item.createPr.note || undefined);
      const number = Number(opened.url.split("/").pop());
      if (!thread.prs?.some((pr: Json) => pr.number === number)) {
        await project.threads.handle({ op: "attach-pr", thread: thread.id, pr: { number, url: opened.url, head: thread.branch, base: "main", state: "open" } });
      }
      await close("allowed", { url: opened.url });
      await sendMessage(project.operator, "all", `PR #${number} opened: ${opened.url}${by ? " · by " + by : ""}`, { system: true, onPublished: project.hub.record }).catch(() => {});
      return { status: opened.created ? "PR opened" : "PR exists", url: opened.url };
    } catch (err: Json) {
      const why = err instanceof LandRefused ? err.message : String(err?.message || err);
      await close("cancelled", { why });
      return { status: "Refused", why };
    }
  }

  // A sandbox change card (lib/sandbox-proposal.ts): the tap applies on this host, like the limit card's pick and the
  // run-in-terminal click. Nothing here reads a bus reply: a forged `reply <id> allow` leaves the proposal pending.
  // The O_EXCL claim in applySandboxChange / denySandboxChange makes a proposal apply exactly once per machine.
  async function answerSandboxChange(project: Json, id: string, decision: Json, by: string | undefined) {
    if (hosted) reject(403, "Sandbox changes apply on the host machine");
    if (!["allow", "deny"].includes(decision as string)) reject(400, "Decision must be allow or deny");
    const cards = project.hub.events(project.topic)
      .map((event: Json) => parseEnvelope(event.message))
      .filter((e: Json) => (e?.kind === "approval" || e?.kind === "approval-view") && e.id === id);
    // A second card under this id could have swapped the change after the operator read the first one.
    if (cards.length !== 1) reject(409, "Two cards share this proposal id; ask the agent to propose again");
    const raw = cards[0];
    if (raw.kind !== "approval" || raw.tool !== SANDBOX_CHANGE_TOOL) reject(404, "Unknown sandbox change");
    const where = { stateDir: project.cfg.stateDir, project: project.cfg.project, id, by: by || "operator" };
    const session = typeof raw.session === "string" ? raw.session : undefined;
    if (decision === "deny") {
      const denied = denySandboxChange({ ...where, why: "denied from the phone UI" });
      if (denied.status !== "denied") reject(409, "This request has closed");
      await announceChangeDecision(project.operator, { id, session, reason: "denied", detail: `denied by ${by || "operator"}`, system: true, onPublished: project.hub.record });
      return { sent: true, status: "Deny sent" };
    }
    const applied = await applySandboxChange({ ...where, change: raw.change, env });
    if (applied.status === "already") reject(409, "This request has closed");
    if (applied.status === "failed") {
      await announceChangeDecision(project.operator, { id, session, reason: "cancelled", detail: applied.why, system: true, onPublished: project.hub.record });
      return { status: "Refused", why: applied.why };
    }
    await announceChangeDecision(project.operator, { id, session, reason: "allowed", detail: applied.detail, system: true, onPublished: project.hub.record });
    return { status: "Applied", detail: applied.detail };
  }

  // A limit card's pick: "Wait for reset" acknowledges; a replacement starts a session (lib/limit-alert.ts chooseLimit). No bus reply: no hook waits.
  // A signed-approval card: Allow publishes an Ed25519 approval bound to this card, session, tool and input hash (lib/approval-signer.ts).
  async function answerSigned(project: Json, approval: Json, answer: Json, by: string | undefined) {
    if (answer !== "allow" && answer !== "deny") reject(400, "Decision must be allow or deny");
    if (answer === "allow" && hosted) reject(403, "Sign approvals on the agent machine");
    const reply = answer === "allow"
      ? `allow ${signApproval(ensureApprovalKey(env), { session: approval.signed.session, tool: approval.tool, inputHash: approval.signed.inputHash, requestId: approval.id, ...(isGithubLogin(by) ? { by } : {}) })}`
      : "deny";
    await publishDecision(project, approval.id, `reply ${approval.id} ${reply}`, by, (value: string) => replyDecision(approval, value));
    return { sent: true, status: answer === "allow" ? "Signed allow sent" : "Deny sent" };
  }

  async function answerLimit(project: Json, approval: Json, answer: Json) {
    if (hosted) reject(403, "Handle usage limits on the agent machine");
    const label = Object.values(parseChoice(approval.questions, answer) ?? {})[0];
    // Text typed in Other, not a listed option, names a harness or model (lib/limit-alert.ts typedReplacement).
    const listedOption = (approval.questions?.[0]?.options ?? []).some((o: Json) => o.label === label);
    const result = await chooseLimit(project.cfg, { id: approval.id, ...(listedOption ? { label } : { typed: label }), start, env });
    if (result.status === "duplicate") reject(409, result.detail);
    if (result.status === "failed") reject(400, result.detail);
    // The pick closes the card on every phone: no second pick, and the waiting dot clears.
    await publish(project.cfg, project.topic, limitEndMessage(project.cfg, approval.id, "answered")).catch(() => {});
    if (result.status === "waiting") return { sent: true, status: "Waiting for reset" };
    return { sent: true, status: `Started ${result.session}`, session: result.session, detail: result.detail };
  }

  /**
   * Skip: closes an open decision without answering it. An approval, choice, question or limit card gets an approval-end with reason
   * "skipped" and no reply, so a waiting hook returns no decision and the harness's own prompt stays in charge. A task question is
   * cleared with a progress line. A runner-owned approval has no terminal prompt to fall back on, so it cannot be skipped.
   */
  async function skipDecision(project: Json, { id, taskId }: { id?: Json; taskId?: Json }, by: string | undefined) {
    const who = by ? `operator:${by}` : "operator";
    if (taskId !== undefined) {
      if (hosted) reject(403, "Skip task questions on the agent machine");
      if (!project.tasks || typeof taskId !== "string") reject(400, "Give the task id");
      const result = { status: "Skipped", detail: taskId };
      let task;
      try { task = project.tasks.get(taskId); }
      catch (err: Json) {
        if (err instanceof TaskNotFoundError) return result;
        reject(404, err.message);
      }
      if (!task.question || task.question.answer) reject(409, "This task has no open question");
      try { await project.tasks.update(taskId, { ask: null, progress: { by: who, text: SKIPPED_PROGRESS } }); }
      catch (err: Json) {
        if (err instanceof TaskNotFoundError) return result;
        reject(400, err.message);
      }
      broadcast();
      return result;
    }
    if (typeof id !== "string" || !APPROVAL_ID.test(id)) reject(400, "Invalid decision");
    const items = channel(project).map(entry);
    const hasApproval = items.some((e: Json) => e?.kind === "Approval" && e.approval.id === id);
    if (!hasApproval && !items.some((e: Json) => e?.kind === "Question" && e.question === id)) return { status: "Skipped" };
    await resolveDecision(project, id, async (_events: Json, replies: Json) => {
      if (hasApproval) {
        const approval = findApproval(project, id);
        if (approval.owned) reject(409, "A runner session has no terminal prompt; answer this request");
        if (replies.some((value: Json) => replyDecision(approval, value))) reject(409, "This request has closed");
        if (approval.tool === LIMIT_TOOL) {
          if (hosted) reject(403, "Handle usage limits on the agent machine");
          const result = await skipLimit(project.cfg, id);
          if (result.status !== "skipped") reject(409, result.detail);
        }
      } else if (replies.length) reject(409, "This question has closed");
      const end = encodeEnvelope("approval-end", { from: "operator", id, reason: "skipped", ...(by ? { by } : {}), ts: new Date().toISOString() }, project.cfg.wire);
      await publish(project.cfg, project.topic, end, { title: "temmo approval skipped", priority: 1, onPublished: project.hub.record });
    });
    return { status: "Skipped" };
  }

  async function resolveDecision(project: Json, id: Json, resolve: Json) {
    const pending = project.publishingDecisions ??= new Set();
    const events = channel(project);
    const { ends, replies } = outcomes(events);
    if (pending.has(id) || ends.has(id)) reject(409, "This request has closed");
    pending.add(id);
    try {
      await resolve(events, replies.get(id) ?? []);
    } finally {
      pending.delete(id);
    }
  }

  async function publishDecision(project: Json, id: Json, reply: Json, by: string | undefined, valid: (value: string) => Json = Boolean) {
    await resolveDecision(project, id, async (_events: Json, replies: Json) => {
      if (replies.some(valid)) reject(409, "This request has closed");
      await publish(project.cfg, project.topic, reply, { title: replyTitle(project.cfg, by), onPublished: project.hub.record });
    });
  }

  // An A2UI surface action: a choice's picks become the answers object, a question's text the reply body.
  async function answerSurface(project: Json, answer: Json, by: string | undefined) {
    if (answer.kind === "approval") {
      const approval = findApproval(project, answer.id);
      const answers = approval.questions && answer.picks ? choiceAnswers(approval.questions, answer.picks, answer.other) : undefined;
      return answerApproval(project, answer.id, { decision: answer.decision, answers }, by);
    }
    const text = answer.body.trim();
    if (!/^[a-f0-9]{12}$/.test(answer.question) || !text || text.length > 2000) reject(400, "Enter 1–2000 characters");
    const reply = `reply ${answer.question} ${text}`;
    if (Buffer.byteLength(reply) > MESSAGE_MAX_BYTES) reject(400, "Reply exceeds the size limit");
    await publishDecision(project, answer.question, reply, by);
    return { sent: true };
  }

  // Harnesses each project can start, cached because it scans PATH.
  function startable(project: Json) {
    if (hosted) return [];
    if (!project.startable || Date.now() - project.startable.at > STARTABLE_CACHE_MS) project.startable = { at: Date.now(), list: availableHarnesses(project.cfg, env) };
    return project.startable.list;
  }

  // Start places (folder, worktree, openshell) for the project, cached like startable().
  function startPlaces(project: Json) {
    if (hosted) return [];
    if (!project.places || Date.now() - project.places.at > STARTABLE_CACHE_MS) project.places = { at: Date.now(), list: availablePlaces(project.cfg, env) };
    return project.places.list;
  }

  // A project's checkout, for the git reads behind review packets; "" when it is unregistered or missing.
  function taskRoot(project: Json) {
    try { return projectRoot(project.cfg.project, env); } catch { return ""; }
  }

  const canLand = (project: Json) => !hosted && project.tasks && taskRoot(project) === landingCheckout;

  // The plain-text diff of one build, capped so a huge change cannot exhaust memory or the connection.
  async function diffRange(root: string, base: Json, commit: Json) {
    const { stdout } = await runFile("git", ["diff", "--no-ext-diff", "--no-textconv", base, commit, "--"],
      { cwd: root, timeout: 10_000, maxBuffer: DIFF_MAX_BYTES }).catch(() => reject(422, "The build diff is unavailable or larger than 4 MiB"));
    return stdout;
  }

  function snapshot({ project, harness, session, scope, thread, history: wantHistory, progress: wantProgress }: { project: Json; harness: string; session: string; scope?: string; thread?: string; history?: boolean; progress?: boolean }) {
    const last = lastMessages(project);
    const list = agents(project, last);
    // A session whose worktree was deleted has no card to answer on, so it does not count as waiting either.
    const waiting = waitingIds(project, placed(list));
    const mode = latestMode([...projects.values()].flatMap(item => item.hub.events(item.topic))).mode;
    // Home covers every project's hub; Sessions only this project. Both ride the same pushed state event.
    const own = sessionCards(project, list, mode);
    const cardsById = new Map<string, Json>(own.map((card: Json) => [card.id, card]));
    // Child sessions join their parent's subagents on the agent list only; the cards nest them already (sessionTree).
    const kids = childRuns(own);
    const hidden = hiddenProjects();
    const shown = [...projects.values()].filter(item => !hidden.has(item.cfg.project));
    // Another project's agents and cards, built once per snapshot: each reads that project's whole session registry.
    const otherAgents = new Map<Json, Json>();
    const agentsOf = (item: Json) => otherAgents.get(item) ?? otherAgents.set(item, agents(item, lastMessages(item))).get(item);
    const otherCards = new Map<Json, Json>();
    const cardsOf = (item: Json) => otherCards.get(item) ?? otherCards.set(item, sessionCards(item, agentsOf(item), mode)).get(item);
    const cards = scope === "home" ? shown.flatMap(item => item === project ? sessionCards(item, list, mode)
      : item.failed ? [] : cardsOf(item))
      : scope === "sessions" ? sessionCards(project, list, mode) : undefined;
    const runs = listRuns(project.cfg);
    const finished = finishedRuns(project);
    // Each agent's compactions, clears and model switches from the activity in memory; only the compactions view asks (history=1).
    const history = wantHistory ? sessionHistory(activityList(project)) : new Map();
    return {
      project: project.cfg.project, operator: project.operator.peer, mode, alerts: readAlertLevel(env),
      // Sessions per project as running and inactive, read by the sidebar rows; kept apart from projects. A session
      // whose worktree was deleted has no card, so it is not counted either.
      projectCounts: Object.fromEntries(shown.map(item => [item.cfg.project, sessionCounts(item === project ? own : item.failed ? [] : cardsOf(item))])),
      // Waiting counts per project, present only when above 0; a failed project has no sessions to count.
      projects: shown.map(item => {
        const count = item === project ? waiting.size : item.failed ? 0 : waitingIds(item, placed(agentsOf(item))).size;
        return { id: item.cfg.project, peers: item.cfg.peers, ...(isProjectPaused(item.cfg) ? { paused: true } : {}), ...(count ? { waiting: count } : {}) };
      }),
      // Registered projects marked closed, listed so the sidebar can reopen them.
      closedProjects: closedProjectNames(env).filter(name => !removed.has(name) && (!hosted || projects.has(name))),
      // Projects auto-joined from a session's repo have no projects.json entry, so Close and Delete do not apply.
      autoProjects: shown.map(item => item.cfg.project).filter(name => !readProjectsFile(env).some(entry => entry?.project === name)),
      view: { harness, session, ...(scope ? { scope } : {}) },
      // A run request shows in its session's view and in that session's thread, nowhere else (web/server/run-terminal.ts).
      ...runTerminal.snapshot(project.cfg, [...(session ? [session] : []), ...(thread ? project.threads?.list()?.find((item: Json) => item.id === thread)?.sessions || [] : [])]),
      harnesses: harnesses(project, placed(list), last),
      // Unfinished subagent runs ride on each agent for the composer's @session/run picker.
      agents: list.map(agent => {
        const card = cardsById.get(agent.id);
        const subagents = [...(card?.subagents || []), ...(kids.get(agent.id) || [])];
        const owned: Json = agent.peer === "claude" && agent.id === session ? readOwned(project.cfg, agent.session) : null;
        const modelControl = owned?.address === agent.id && ["idle", "running"].includes(owned.status)
          ? { current: owned.model || "", busy: owned.status === "running" } : null;
        const { lastActivityAt, openCallAt, turnStartAt, afkHold, pending, team, role } = card || {};
        // The runner's status for a session it holds; the UI offers Stop and End on it.
        const held: Json = owned ?? readOwned(project.cfg, agent.session);
        const runnerStatus = held?.address === agent.id && held.status !== "ended" ? String(held.status) : "";
        // The held session's mode and place, so the Actions menu's /mode lists what the approval card's menu lists.
        const runnerMode = runnerStatus && typeof held.permissionMode === "string" ? { current: held.permissionMode, place: typeof held.place === "string" ? held.place : "folder" } : null;
        const base = { ...agent, ...(runnerStatus ? { runnerStatus } : {}), ...(runnerMode ? { runnerMode } : {}), lastActivityAt, openCallAt, turnStartAt, afkHold, pending, ...(team ? { team, role } : {}), ...(subagents.length ? { subagents } : {}),
          ...(finished.has(agent.id) ? { finishedSubagents: finished.get(agent.id) } : {}), ...(modelControl ? { modelControl } : {}) };
        // Context telemetry and instruction files from the session's state file (lib/usage.ts).
        const context = readContext({ stateDir: project.cfg.stateDir, project: project.cfg.project, peer: agent.peer, session: agent.session } as Cfg);
        const withContext = context.tokens !== null || context.files.length ? { ...base, context } : base;
        const withHistory = history.has(agent.id) ? { ...withContext, history: history.get(agent.id) } : withContext;
        return waiting.has(agent.id) ? { ...withHistory, waiting: true } : withHistory;
      }),
      messages: thread ? threadPosts(project, thread, list) : scope === "home" ? [] : messages(project, { harness, session }, list),
      // The project or session chat shows only what came after this (epoch seconds; 0 when never cleared).
      cleared: thread || scope === "home" ? 0 : project.hub.history.cleared(chatKey(project.cfg.project, session)),
      ...(cards ? { sessions: cards } : {}),
      ...(scope === "home" ? {
        ...(!hosted ? { shipped: shown.flatMap(item => item.failed ? [] :
          shippedTasks(item.tasks, item.cfg.project, taskRoot(item))).sort((a, b) => b.at - a.at) } : {}),
        unavailable: shown.filter(item => item.failed).map(item => item.cfg.project),
        // Only the Recent progress view asks (progress=1), so Home's other views skip the scan.
        ...(wantProgress ? { progress: shown.flatMap(item => item.failed ? [] : progressPosts(item))
          .sort((a: Json, b: Json) => b.time - a.time).slice(0, MAX_PROGRESS) } : {}) } : {}),
      // Every scope carries every shown project's decisions, so the bell counts them anywhere.
      decisions: shown.flatMap(item => item.failed ? [] : projectDecisions(item, item === project ? runs : listRuns(item.cfg),
        item === project ? list : cards ? cards.filter((card: Json) => card.project === item.cfg.project) : agentsOf(item))),
      taskDecisions: shown.flatMap(item => item.failed ? [] : projectTaskQuestions(item, item === project ? runs : listRuns(item.cfg),
        item === project ? list : cards ? cards.filter((card: Json) => card.project === item.cfg.project) : agentsOf(item))),
      ...((scope === "home" ? shown.some(canLand) : canLand(project)) ? { landing } : {}),
      ...(hosted ? { hosted: true } : {}),
      // A tree other than main serves this UI (`temmo deploy --from`); the header shows a banner.
      ...(hosted ? {} : deployedField(env)),
      startable: startable(project),
      threads: project.threads?.list() || [],
      // The new-session default (defaults.json startDefault, else cursor on deepseek); the form prefills it when available.
      startDefault: startDefaultSetting(env),
      // The describe-a-team writer (TEMMO_TEAM_AUTHOR_MODEL, else cursor deepseek); the composer prefills it and can override it.
      authorDefault: authorModel(env),
      // Native code mode for new starts (defaults.json codeMode, default on); the composer prefills its toggle.
      codeModeDefault: codeModeDefault(env),
      startPlaces: startPlaces(project),
      // The configured start place (defaults.json startPlace) and the harnesses OpenShell can take; the composer preselects from both.
      startPlace: startPlaces(project).includes(startPlaceSetting(env)) ? startPlaceSetting(env) : "folder",
      openshellHarnesses: startPlaces(project).includes("openshell") ? openshellHarnesses(env) : [],
      teams: Object.entries(hosted ? {} : listTeams(project.cfg, env)).map(([id, members]) => ({ id, members })),
      patterns: hosted ? [] : patternRows(project.cfg, env),
      templates: teamTemplates(),
      runs: runs.slice(0, 20),
      tasks: taskBoard(project.tasks, list, runs, project.tasks ? listOwned(project.cfg) : [],
        hosted ? undefined : task => stoppedBuilder(project.cfg.project, task, env),
        project.tasks ? (task, sessions) => builderAssignment(project.cfg.project, task, sessions, env) : undefined,
        hosted ? undefined : { project: project.cfg.project, root: taskRoot(project) }),
    };
  }

  // Listed patterns for the Patterns page; removable marks the project's own patterns and teams (global teams stay in teams.json).
  function patternRows(cfg: Json, env: NodeJS.ProcessEnv) {
    const removable = removableNames(cfg, env);
    return Object.values(listPatterns(cfg, env)).map((entry) => {
      const { name, source, legacy, invalid, description, roles, handoffs } = entry;
      return {
        name, source, legacy: legacy === true, removable: removable.has(name), ...(invalid ? { invalid } : {}), ...(description ? { description } : {}), roles, handoffs,
        ...(source !== "team" ? { dot: teamTextOf(entry) } : {}), ...(source === "project" ? { editable: true } : {}),
        // A team.dot team: the only kind /team-permission can rewrite.
        ...(entry.file ? { teamFile: true } : {}),
      };
    });
  }

  // One session's activity, or every allowed agent's for the project overview, oldest first.
  function activityList(project: Json, session?: Json, events?: Json) {
    return scopedActivity(project, session, events).map(activityItem);
  }

  function scopedActivity(project: Json, session: Json, events = project.hub.events) {
    const { cfg } = project;
    return events(project.activity).filter((event: Json) => {
      const item = activityItem(event);
      return item && (!cfg.peers.length || cfg.peers.includes(peerOf(item.agent))) && (!session || item.agent === session);
    });
  }

  // Activity travels as deltas: a reset with the full list, then only rows newer than the last one sent.
  function pushActivity(client: Json) {
    if (!client.activity) return;
    const list = scopedActivity(client.project, client.session);
    const at = client.activitySent === undefined ? -1 : list.findIndex((item: Json) => item.id === client.activitySent);
    const reset = at < 0 && !(client.activitySent === "" && list.length === 0);
    const items = reset ? list : list.slice(at + 1);
    if (!reset && !items.length) return;
    client.activitySent = list.at(-1)?.id ?? "";
    for (const item of items) client.send(activityFrame(item));
    client.send(buildEvent(EventType.CUSTOM, { name: ACTIVITY_BATCH, value: { reset } }));
  }

  // A2UI surfaces for the cards on screen: one ACTIVITY_SNAPSHOT per surface whose operations changed since the last push.
  function pushSurfaces(client: Json, current: Json) {
    const entries = [...(current.messages || []), ...(current.sessions || []).flatMap((card: Json) => card.pending || [])];
    const sent = new Map();
    const now = Date.now();
    for (const surface of [...entries.map(entry => surfaceOf(entry, now) || prSurfaceOf(entry, now)), ...runTerminal.surfaces(current, now)]) {
      if (!surface || sent.has(surface.id)) continue;
      const json = JSON.stringify(surface.operations);
      sent.set(surface.id, json);
      if (client.surfaces.get(surface.id) === json) continue;
      client.send(buildEvent(EventType.ACTIVITY_SNAPSHOT, {
        messageId: surface.id, activityType: A2UI_ACTIVITY, content: { a2ui_operations: surface.operations }, replace: true,
      }));
    }
    // Surfaces that left the screen are dropped, so a long connection does not grow the map.
    client.surfaces = sent;
  }

  // Surfaces go before the state frame: a client that stops reading at the state frame must not get frames after it.
  function push(client: Json, views?: Map<string, ReturnType<typeof snapshot>>) {
    if (client.authorized && !client.authorized()) return client.disconnect();
    const key = JSON.stringify([client.project.cfg.project, client.harness, client.session, client.scope, client.thread, client.history]);
    const current = views?.get(key) ?? snapshot(client);
    views?.set(key, current);
    client.hasQueuedMessages = Boolean(client.session && current.messages.some(item => item.queued));
    client.hasOpenTasks = current.tasks.tasks.some(task => task.status !== "done");
    client.hasReview = current.tasks.tasks.some(task => task.review && !task.review.decision);
    client.hasRunningJobs = current.agents.some(agent => agent.runningJobs) || current.sessions?.some((agent: Json) => agent.runningJobs);
    pushSurfaces(client, current);
    const state = JSON.stringify(buildEvent(EventType.STATE_SNAPSHOT, { snapshot: current }));
    if (state !== client.last) {
      if (!client.last) client.write(`event: state\ndata: ${JSON.stringify(current)}\n\n`);
      client.last = state;
      client.write(`data: ${state}\n\n`);
    }
    pushActivity(client);
  }

  async function load(client: Json) {
    const { project, harness, session } = client;
    const { hub } = project;
    try {
      const required = [project.status, project.topic];
      if (harness) required.push(inboxOf(project, harness));
      // The thread view reads its channel posts from the thread's own topic (docs/threads.md "Thread channels"); a session's direct chat does not.
      for (const id of new Set([client.thread].filter(Boolean))) {
        const topic = threadTopic(project.cfg.project, id);
        // The hub keeps a topic's subscription only while it is known, so a new post reaches the open view.
        known.add(topic);
        required.push(topic);
      }
      // Project and session chats need activity for typed prompts in their first snapshot.
      const activity = hub.open(project.activity, { tailBytes: ACTIVITY_TAIL_BYTES });
      const needsActivity = client.activity || client.scope || session || !harness;
      if (!needsActivity) activity.catch(() => {});
      // Other inboxes feed last-message times and receipts feed ticks; a failure is tolerated. Opening all at once lets the hub subscribe once.
      const optional = Promise.allSettled([project.receipts, ...project.inboxes.values()].filter(name => !required.includes(name)).map(name => hub.open(name)));
      const opened = await Promise.allSettled([...required.map(name => hub.open(name)), ...(needsActivity ? [activity] : [])]);
      const failed = opened.find(result => result.status === "rejected");
      if (failed && ![project.topic, project.activity, ...project.inboxes.values()].some(name => hub.history.events(name, 1).length)) throw failed.reason;
      await optional;
      // Home needs status, broadcast and activity of every other project; one that fails is listed as unavailable.
      if (client.scope === "home") {
        await Promise.all([...projects.values()].filter(item => item !== project).map(async item => {
          const opened = await Promise.allSettled([item.status, item.topic, item.activity].map(name =>
            item.hub.open(name, name === item.activity ? { tailBytes: ACTIVITY_TAIL_BYTES } : undefined)));
          item.failed = opened.some(result => result.status === "rejected");
        }));
      }
      client.ready = true;
      push(client);
    } catch (err: Json) {
      client.send(buildEvent(EventType.CUSTOM, { name: STREAM_ERROR, value: { error: failure(err, "events").message } }));
    }
  }

  function view(url: Json) {
    const project = projectFor(url.searchParams.get("project"));
    const { cfg } = project;
    const session = url.searchParams.get("session") || "";
    let harness = url.searchParams.get("harness") || "";
    if (session) harness = recipient(cfg, session, true);
    else if (harness && (!isValidName(harness) || harness === "all" || harness === "operator" ||
        (cfg.peers.length && !cfg.peers.includes(harness)))) reject(400, "Unknown harness");
    // view=activity adds the activity stream: one session's, or the project overview without a session.
    const mode = url.searchParams.get("view");
    // view=home adds every project's session cards; view=sessions this project's.
    const scope = mode === "home" || mode === "sessions" ? mode : "";
    // thread=<id> makes the feed that thread's channel posts (docs/threads.md "Thread view").
    const thread = url.searchParams.get("thread") || "";
    if (thread && !THREAD_ID.test(thread)) reject(400, "Unknown thread");
    return { project, harness: scope === "home" ? "" : harness, session: scope === "home" ? "" : session, activity: mode === "activity", scope, thread, history: url.searchParams.get("history") === "1", progress: scope === "home" && url.searchParams.get("progress") === "1" };
  }

  // GET /api/land: the open PRs into main with their checks, and the last deploy result.
  async function landApi(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Landing is unavailable in hosted mode");
      return json(200, { prs: await land.list(), deploy: await land.lastDeploy(env) });
    } catch (err: Json) {
      return json(err.status || 502, { error: err.message });
    }
  }

  // The signed-in GitHub user, or a 401 while sign-in is on; null while it is off.
  function caller(request: Request) {
    if (!auth) return null;
    return auth.user(request) || reject(401, "Sign in with GitHub");
  }

  // /api/auth/<step>; without github.json only "me" answers, saying sign-in is off.
  async function authApi(request: Request, step: Json) {
    if (auth) return auth.route(request, step);
    return step === "me" ? json(200, { enabled: false, user: null }) : json(404, { error: "GitHub sign-in is not configured" });
  }

  function events(request: Request) {
    let selected;
    try {
      caller(request);
      selected = view(new URL(request.url));
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
    let client: Json;
    let keepalive: NodeJS.Timeout | undefined;
    const close = () => {
      clearInterval(keepalive);
      clients.delete(client);
    };
    const body = new ReadableStream({
      start(controller) {
        client = {
          ...selected, ready: false, last: "", surfaces: new Map(),
          ...(hosted ? {
            authorized: () => Boolean((auth as Auth).user(request)),
            disconnect() { if (clients.has(client)) client.end(); },
          } : {}),
          end() {
            close();
            try { controller.close(); } catch { /* already closed or cancelled */ }
          },
          send(event: Json) { this.write(`data: ${JSON.stringify(event)}\n\n`); },
          write(text: Json) {
            try { controller.enqueue(encoder.encode(text)); } catch { close(); }
          },
        };
        clients.add(client);
        keepalive = setInterval(() => {
          if (client.authorized && !client.authorized()) return client.disconnect();
          client.write(": keepalive\n\n");
          // A process can exit without a task or job registry write, and a build review shows a branch that can move.
          // Home also picks up merges that move origin/main without changing a task.
          // A local delivery claim can complete without a receipt or registry update.
          if (client.ready && (client.hasQueuedMessages || client.hasRunningJobs || client.hasOpenTasks || client.hasReview || (!hosted && client.scope === "home")) && clients.has(client)) push(client);
        }, KEEPALIVE_MS);
        keepalive.unref?.();
        // An aborted request also ends the body, so a reader of the stream sees it finish instead of waiting forever.
        request.signal?.addEventListener("abort", () => {
          close();
          try { controller.close(); } catch { /* already closed or cancelled */ }
        }, { once: true });
        void load(client);
      },
      cancel: close,
    });
    return new Response(body, {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
    });
  }

  // The archive endpoint remains usable while transport is down.
  function history(request: Request, by: string | undefined, body: Json) {
    const { project, harness, session } = view(new URL(request.url));
    if (typeof body.query !== "string" || body.query.length > 200) reject(400, "Invalid search query");
    if (hiddenProjects().has(project.cfg.project)) reject(404, "Project is closed");
    const store = project.hub.history;
    const conversation = JSON.stringify([project.cfg.project, harness, session]);
    const reader = by?.toLowerCase() || "";
    const topics = new Map();
    const sequences = new Map();
    function events(topic: Json) {
      if (!topics.has(topic)) {
        const rows = store.events(topic);
        for (const row of rows) sequences.set(row.id, row.sequence);
        topics.set(topic, rows);
      }
      return topics.get(topic);
    }
    const list = messages(project, { harness, session }, agents(project, lastMessages(project)), { events, archived: true });
    const incoming = new Map(list.filter(item => item.from !== "operator" && !item.system && item.kind !== "Reply")
      .map(item => [item.id, sequences.get(item.id)]));
    const query = body.query.trim().toLowerCase();
    const matches = list.filter(item => !query || [item.body, item.sender, item.attachment?.name]
      .some(value => typeof value === "string" && value.toLowerCase().includes(query)));
    const before = body.before === undefined ? matches.length : matches.findIndex(item => item.id === body.before);
    if (before < 0) reject(400, "Unknown history cursor");
    if (body.read !== undefined) {
      const sequence = incoming.get(body.read);
      if (!sequence) reject(400, "Unknown message");
      store.mark(conversation, reader, sequence);
    }
    const position = store.position(conversation, reader);
    let unread = 0;
    let newest = 0;
    let latest;
    for (const [id, sequence] of incoming) {
      if (sequence > position) unread++;
      if (sequence > newest) {
        newest = sequence;
        latest = id;
      }
    }
    const page = matches.slice(Math.max(0, before - 50), before).reverse();
    return json(200, { messages: page, next: before > 50 ? page.at(-1).id : null, unread, latest });
  }

  /**
   * The submitted build's changes as plain text, read from the project checkout for the packet named in the query.
   * The commit and base come from the stored packet, never the request, so a URL cannot ask for an arbitrary diff.
   */
  async function reviewDiff(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Build reviews are unavailable in hosted mode");
      const query = new URL(request.url).searchParams;
      const project = projectFor(query.get("project"));
      const id = query.get("id");
      const task = project.tasks && typeof id === "string" ? project.tasks.list().find((item: Json) => item.id === id) : undefined;
      const review = task?.review;
      if (!review || review.submission !== query.get("submission")) reject(404, "Review packet unavailable");
      const root = taskRoot(project);
      if (!root) reject(409, "The project checkout is unavailable");
      const diff = await diffRange(root, review.base, review.commit);
      return new Response(diff, { headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      } });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  /**
   * A thread's changes as plain text: its worktree against the merge-base with its base ref, uncommitted edits and
   * untracked files included.
   * The worktree must be one git lists for the project checkout, so a stored path cannot point the diff elsewhere.
   */
  async function threadDiff(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Thread diffs are unavailable in hosted mode");
      const query = new URL(request.url).searchParams;
      const project = projectFor(query.get("project"));
      const id = query.get("thread") ?? "";
      if (!THREAD_ID.test(id)) reject(400, "Invalid thread id");
      const thread = project.threads?.list().find((item: Json) => item.id === id);
      if (!thread) reject(404, "Thread unavailable");
      const root = taskRoot(project);
      if (!root) reject(409, "The project checkout is unavailable");
      const gitFile = findExecutable("git", env.PATH);
      if (!gitFile) reject(409, "git is not installed");
      const run = gitRunner(gitFile, env);
      const listed = parseWorktreeList((await run(["worktree", "list", "--porcelain"], root)).stdout).map(row => row.path);
      const tree = thread.worktree || root;
      if (!listed.includes(tree)) reject(409, "The thread's worktree is not part of the project checkout");
      let base = "";
      for (const ref of [thread.baseRef, ...THREAD_BASES]) {
        if (!ref || refInputError(ref, "base")) continue;
        const found = await run(["merge-base", "--end-of-options", ref, "HEAD"], tree);
        if (found.code === 0 && found.stdout.trim()) { base = found.stdout.trim(); break; }
      }
      if (!base) reject(409, "No base ref resolves for this thread");
      const { stdout } = await runFile(gitFile, ["diff", "--no-ext-diff", "--no-textconv", base, "--"],
        { cwd: tree, env, timeout: 10_000, maxBuffer: DIFF_MAX_BYTES }).catch(() => reject(422, "The thread diff is unavailable or larger than 4 MiB"));
      const added = await untrackedDiff(gitFile, tree, env, { fileBytes: UNTRACKED_FILE_BYTES, totalBytes: DIFF_MAX_BYTES - Buffer.byteLength(stdout) });
      return new Response(stdout + added, { headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      } });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // Branches or worktrees of the project checkout for the start toolbar, filtered and capped here; "#123" adds that PR's head.
  async function refs(request: Request) {
    try {
      caller(request);
      if (hosted) reject(403, "Branches are unavailable in hosted mode");
      const query = new URL(request.url).searchParams;
      const project = projectFor(query.get("project"));
      const kind = query.get("kind") ?? "branches";
      if (!REF_KINDS.includes(kind)) reject(400, "kind must be branches or worktrees");
      const q = (query.get("q") ?? "").trim();
      if (q.length > REF_NAME_MAX) reject(400, "The search is too long");
      const root = taskRoot(project);
      if (!root) reject(409, "The project checkout is unavailable");
      const gitFile = findExecutable("git", env.PATH);
      if (!gitFile) reject(409, "git is not installed");
      const run = gitRunner(gitFile, env);
      if (kind === "worktrees") return json(200, await listWorktrees(run, root, { query: q }));
      const ghFile = findExecutable("gh", env.PATH);
      const pr = PR_QUERY.exec(q);
      const listed = await listBranches(run, root, { query: pr ? "" : q });
      return json(200, { ...listed, gh: Boolean(ghFile), pr: ghFile && pr ? await prHead(ghFile, run, root, Number(pr[1]), env) : null });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  async function handle(request: Request, action: Json) {
    try {
      if (request.method !== "POST" || !ACTIONS.includes(action)) reject(404, "Unknown route");
      const by = caller(request)?.login;
      if (hosted && !HOSTED_ACTIONS.has(action)) reject(403, "This action is unavailable in hosted mode");
      assertSameOrigin(request, allowedOrigin);
      const contentType = request.headers.get("content-type")?.split(";")[0].trim();
      const upload = action === "send" && contentType === "multipart/form-data";
      if (!upload && contentType !== "application/json") reject(415, "JSON required");
      if (action === "history") return history(request, by, await payload(request));
      const { input, attachment }: { input: Json; attachment?: Json } = upload ? await imagePayload(request) : { input: await payload(request) };
      const { project: name, paused, target, body, queueAction, question, mode, level: alertLevel, id, status: taskStatus, decision, answers, harness, prompt, place, worktree, openshell, base, branch, worktreePath, urgent, sendAnyway, model, startMode, codeMode, permission, team: teamName, members, editTeam, delete: deleteTeamName, replyTo, quote, command, pattern: patternSpec, deletePattern: deletePatternName, copyPattern: copyPatternName, replace: replacePatternName, checkDot, teamDot, teamNew, startPattern, task: patternTask, advanceRun: advanceRunId, advanceEvent, advanceNote, advanceConfirmation, authorRequest, authorDot, authorScope, authorCurrent, authorTurns, authorHarness, authorModel: authorModelName, authorReplace, forwardedProps, answer: decisionText, commit, submission, note: reviewNote, taskId } = input;
      // Merges one PR whose checks are green at the head the operator reviewed, then starts deploy detached.
      if (action === "land") {
        const number = input.number;
        const headSha = typeof input.headSha === "string" ? input.headSha : "";
        if (!Number.isInteger(number) || number < 1 || !/^[0-9a-f]{40}$/.test(headSha)) reject(400, "Give the PR number and its head commit");
        try {
          await land.merge(number, headSha);
        } catch (err: Json) {
          reject(err instanceof LandRefused ? 409 : 502, err.message);
        }
        const deploy = await land.startDeploy().then(() => "deploy started", err => "deploy not started: " + err.message);
        return json(201, { status: "Merged", detail: `#${number} merged; ${deploy}` });
      }
      // Pushes a thread's branch and opens its ready-for-review PR into main (or reuses the open one), then attaches the PR to the thread.
      // The optional proof is the commands run and their output; it goes in the PR body.
      if (action === "create-pr") {
        if (hosted) reject(403, "Pull requests are unavailable in hosted mode");
        const project = projectFor(name);
        const id = typeof input.thread === "string" ? input.thread : "";
        if (!THREAD_ID.test(id)) reject(400, "Invalid thread id");
        const thread = project.threads?.list().find((item: Json) => item.id === id);
        if (!thread) reject(404, "Thread unavailable");
        if (!thread.branch || !thread.worktree) reject(409, "This thread has no branch to open a PR from");
        if (input.proof !== undefined && typeof input.proof !== "string") reject(400, "proof must be text");
        let opened: { url: string; created: boolean };
        try {
          opened = await land.open(thread.branch, thread.worktree, input.proof ?? undefined);
        } catch (err: Json) {
          reject(err instanceof LandRefused ? 409 : 502, err.message);
        }
        const number = Number(opened.url.split("/").pop());
        if (!thread.prs?.some((pr: Json) => pr.number === number)) {
          await project.threads.handle({ op: "attach-pr", thread: id, pr: { number, url: opened.url, head: thread.branch, base: "main", state: "open" } });
        }
        return json(201, { status: opened.created ? "PR opened" : "PR exists", detail: opened.url, url: opened.url });
      }
      if (action === "afk") {
        if (!MODES.includes(mode)) reject(400, "Mode must be on, off, or quiet");
        await setMode([...projects.values()].map(item => item.cfg), mode, by);
        return json(201, { status: "AFK " + mode, detail: "Sent to " + projects.size + (projects.size === 1 ? " project" : " projects") });
      }
      // Close hides a project from the sidebar and Home; Delete drops its registry entry only (repo, worktrees, message history stay).
      if (action === "close" || action === "reopen") {
        setProjectClosed(env, name, action === "close");
        return json(200, { status: action === "close" ? "Closed" : "Reopened", detail: name });
      }
      if (action === "alerts") {
        writeAlertLevel(env, alertLevel);
        // The level rides the state snapshot, so push one: an open tab must show the new level without waiting for
        // some later message to refresh it. Without this, the choice looks lost until the next unrelated event.
        broadcast();
        return json(200, { status: "Alerts " + alertLevel, detail: alertLevel });
      }
      if (action === "delete") {
        removeProject(env, name);
        removed.add(name);
        return json(200, { status: "Deleted", detail: name });
      }
      if (action === "land-reviews") {
        if (landing.running) reject(409, "A review batch is already running");
        const hidden = hiddenProjects();
        const targets = [...projects].filter(([id, item]) =>
          (name === undefined || id === name) && !hidden.has(id) && canLand(item))
          .map(([name, item]) => ({ name, tasks: item.tasks }));
        if (!targets.length) reject(403, "Select a project registered to the PM checkout");
        landing = { running: true, receipts: [] };
        broadcast();
        landReviews(targets, {
          by: by ? `operator:${by}` : "operator",
          merge: review => runMergeReview(review, env),
          onReceipt(result) {
            landing.receipts.push(result);
            broadcast();
          },
        }).catch(error => { landing.error = error.message; }).finally(() => {
          landing.running = false;
          landing.finished = true;
          broadcast();
        });
        return json(202, { status: "Landing reviews" });
      }
      const project = projectFor(name);
      const { cfg, operator, topic } = project;
      // Clear hides the project or session chat before now; restore shows it again. Bus messages and the UI cache stay.
      if (action === "clear-history") {
        const session = input.session === undefined ? "" : input.session;
        if (session) recipient(cfg, session, true);
        if (input.restore !== undefined && typeof input.restore !== "boolean") reject(400, "restore must be true or false");
        project.hub.history.clear(chatKey(cfg.project, session), input.restore ? 0 : Date.now() / 1000);
        broadcast();
        return json(200, { status: input.restore ? "Chat restored" : "Chat cleared" });
      }
      if (action === "thread") {
        if (!project.threads) reject(403, "Threads are unavailable here");
        return json(200, await project.threads.handle(input));
      }
      if (action === "project-pause") {
        if (!projects.has(name)) reject(400, "Select a project");
        if (typeof paused !== "boolean") reject(400, "paused must be true or false");
        setProjectPaused(cfg, paused);
        broadcast();
        return json(200, { status: paused ? "New work paused" : "New work resumed" });
      }
      if (["start", "continue-builder", "recover-builder"].includes(action) && isProjectPaused(cfg)) reject(409, PROJECT_PAUSED);
      if (action === "approve") return json(201, await answerApproval(project, id, { decision, answers }, by));
      if (action === "skip") return json(201, await skipDecision(project, { id, taskId }, by));

      if (action === "continue-builder") {
        if (!startable(project).includes(harness)) reject(400, "Select an available harness");
        const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
          .continueBuilder({ project: name, taskId: id, harness })
          .catch(() => reject(503, "The session runner is unavailable"));
        if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the continuation");
        broadcast();
        return json(201, result.body);
      }
      if (action === "recover-builder") {
        if (!project.tasks || typeof id !== "string") reject(400, "Give the task id");
        try { await recoverBuilder(cfg.project, id, harness, () => listOwned(cfg), env); }
        catch (err: Json) { reject(409, err.message); }
        broadcast();
        return json(201, { status: "Builder started", detail: id });
      }
      if (["request-outcome", "approve-outcome", "accept-outcome"].includes(action)) {
        if (!project.tasks) reject(400, "Select a project with a task store");
        const step = action.split("-")[0];
        if (step === "approve" && isProjectPaused(cfg)) reject(409, PROJECT_PAUSED);
        let outcome;
        try { outcome = await project.tasks.outcome(step, input); }
        catch (err: Json) { reject(step === "request" ? 400 : 409, err.message); }
        broadcast();
        return json(step === "request" ? 201 : 200, { outcome });
      }
      if (action === "move-task") {
        if (!project.tasks || typeof id !== "string" || !STATUSES.includes(taskStatus)) reject(400, "Give a task id and valid status");
        try { await project.tasks.update(id, { status: taskStatus }); }
        catch (err: Json) { reject(400, err.message); }
        broadcast();
        return json(200, { status: "Task moved", detail: id });
      }
      // The operator's verdict on a build: accept finishes the task at that commit, return queues it with a note.
      if (action === "review") {
        if (!project.tasks || typeof id !== "string" || !REVIEW_ACTIONS.includes(decision)) reject(400, "Invalid build review request");
        if (typeof commit !== "string" || typeof submission !== "string") reject(400, "The review packet is missing its commit");
        // The branch tip is read fresh inside decideReview: a stale read could accept a build the branch has left.
        try {
          await project.tasks.decideReview(id, {
            commit, submission, action: decision, note: typeof reviewNote === "string" ? reviewNote.trim() : "",
            by: by ? `operator:${by}` : "operator", root: taskRoot(project),
          });
        } catch (err: Json) { reject(409, err.message); }
        broadcast();
        return json(201, { status: decision === "accept" ? "Build accepted" : "Build returned", detail: id });
      }
      // The next agent run reads the operator's answer from the task store.
      if (action === "decide") {
        if (!project.tasks) reject(400, "This project has no task store");
        const text = typeof decisionText === "string" ? decisionText.trim() : "";
        if (typeof id !== "string" || !text) reject(400, "Give the task id and an answer");
        try {
          await project.tasks.update(id, { answer: { text, by: by ? `operator:${by}` : "operator" } });
        } catch (err: Json) { reject(400, err.message); }
        return json(201, { status: "Decided", detail: id });
      }
      // AG-UI run input from an A2UI surface: its userAction is the answer, mapped onto the approval or question reply path.
      if (action === "a2ui") {
        const run = runTerminal.answer(cfg, forwardedProps?.a2uiAction?.userAction, by);
        if (run) return json(201, run);
        const pr = prAnswer(forwardedProps?.a2uiAction?.userAction);
        if (pr) return json(201, await openPrRequest(project, pr, by));
        const answer = surfaceAnswer(forwardedProps?.a2uiAction?.userAction);
        if (!answer) reject(400, "Unknown answer");
        return json(201, await answerSurface(project, answer, by));
      }
      if (action === "models") return json(200, await models(cfg.stateDir, env, { peers: cfg.peers }));
      if (action === "team") {
        if (deleteTeamName) {
          return json(201, deleteTeam(cfg, String(deleteTeamName), env));
        }
        if (!teamName || !Array.isArray(members) || !members.length) reject(400, "Enter a team name and at least one member");
        const modelList = await models(cfg.stateDir, env, { peers: cfg.peers });
        return json(201, await createTeam(cfg, String(teamName), members.map(String), env, modelList));
      }
      if (action === "pattern") {
        // The team editor: checkDot parses team.dot for its live preview (no write); teamDot saves it as the project's team file.
        if (checkDot !== undefined) return json(200, checkTeamText(cfg, String(teamName ?? ""), String(checkDot)));
        if (teamDot !== undefined) {
          const modelList = await models(cfg.stateDir, env, { peers: cfg.peers });
          return json(201, await saveTeamText(cfg, String(teamName ?? ""), String(teamDot), env, modelList, { create: teamNew === true }).catch((error) => reject(400, error.message)));
        }
        if (editTeam === true) {
          if (!teamName || !Array.isArray(members) || !members.length || members.some(member => typeof member !== "string")) {
            reject(400, "Enter a team name and at least one member");
          }
          const modelList = await models(cfg.stateDir, env, { peers: cfg.peers });
          const saved = await createTeam(cfg, String(teamName), members, env, modelList, { edit: true })
            .catch((error) => reject(400, error.message));
          broadcast();
          return json(201, saved);
        }
        if (deletePatternName) return json(201, removePattern(cfg, String(deletePatternName), env));
        // Team author: one writing-agent turn from the operator's chat text, then a save of the DOT it drafted.
        if (authorRequest !== undefined) {
          // The composer picks the writer. An unknown harness or model is refused here, before the process starts.
          const writerHarness = authorHarness ? String(authorHarness) : "";
          const writerModel = authorModelName ? String(authorModelName) : "";
          if (writerHarness && (!(START_HARNESSES as readonly string[]).includes(writerHarness) || !startable(project).includes(writerHarness))) {
            reject(400, "That harness is not available for this project");
          }
          if (writerModel) {
            const forHarness = writerHarness || authorModel(env).harness;
            const listed = await models(cfg.stateDir, env, { peers: cfg.peers });
            if (!(listed as Record<string, string[]>)[forHarness]?.includes(writerModel)) reject(400, "That model is not available for this harness");
          }
          const drafted = await authorTeam(cfg, {
            request: String(authorRequest ?? ""), name: String(teamName ?? ""), scope: String(authorScope ?? "project"),
            current: String(authorCurrent ?? ""), turns: Array.isArray(authorTurns) ? authorTurns : [], peers: cfg.peers, startable: startable(project), env,
            ...(writerHarness ? { harness: writerHarness } : {}), ...(writerModel ? { model: writerModel } : {}),
          }).catch((error) => reject(400, error.message));
          return json(201, drafted);
        }
        if (authorDot !== undefined) {
          // The operator confirmed the name: save the draft, replacing an entry only when authorReplace names it.
          const saved = await saveAuthoredTeam(cfg, {
            name: String(teamName ?? ""), dot: String(authorDot), scope: String(authorScope ?? "project"),
            replace: authorReplace === undefined || authorReplace === null ? "" : String(authorReplace),
            env, models: await models(cfg.stateDir, env, { peers: cfg.peers }),
          }).catch((error) => reject(400, error.message));
          return json(201, saved);
        }
        if (copyPatternName) return json(201, await copyPattern(cfg, String(copyPatternName), env, await models(cfg.stateDir, env, { peers: cfg.peers })).catch((error) => reject(400, error.message)));
        if (startPattern) {
          if (isProjectPaused(cfg)) reject(409, PROJECT_PAUSED);
          const started = await startRun(cfg, String(startPattern), String(patternTask ?? ""), env, { start, models: await models(cfg.stateDir, env, { peers: cfg.peers }) })
            .catch((error) => reject(400, error.message));
          return json(201, started);
        }
        // Operator override: the run's active role need not be the caller; the handoff records the operator's login.
        if (advanceRunId) {
          const advanced = await advanceRun(cfg, String(advanceRunId), String(advanceEvent ?? ""), { note: String(advanceNote ?? ""), override: true, confirmation: String(advanceConfirmation ?? ""), by: by ?? "operator", env, start })
            .catch((error) => reject(400, error.message));
          broadcast();
          return json(201, advanced);
        }
        // replace names the pattern the editor opened; a different name in patternSpec renames it.
        const replace = replacePatternName === undefined || replacePatternName === null ? "" : String(replacePatternName);
        return json(201, await savePattern(cfg, patternSpec, { replace }, env, await models(cfg.stateDir, env, { peers: cfg.peers })));
      }
      if (action === "start") {
        if (!startable(project).includes(harness)) reject(400, "That harness is not available for this project");
        // The UI sends worktree / openshell booleans; place is the same choice by name.
        if (worktree === true && openshell === true) reject(400, "Pick a worktree or openshell, not both");
        const named = place ?? (worktree === true ? "worktree" : openshell === true ? "openshell" : undefined);
        if (named !== undefined && !startPlaces(project).includes(named)) reject(400, "That start place is not available for this project");
        // A start in a thread runs in the thread's worktree as a folder start (docs/threads.md).
        const inThread = project.threads ? await project.threads.startIn(input.thread) : null;
        if (inThread && named !== undefined && named !== "folder") reject(400, "A start in a thread runs in the thread's worktree; drop the place");
        if (inThread && codeMode === true) reject(400, "A start in a thread cannot use code mode yet");
        // A start in a thread takes the default place like a tag posted there: OpenShell on the thread's worktree when
        // the project and harness offer it, else a folder start on the host.
        const preferred = defaultStartPlace(startPlaces(project), harness, env);
        const where = inThread ? (preferred === "openshell" ? "openshell" : "folder") : named ?? preferred;
        if (where === "openshell" && !openshellHarnesses(env).includes(harness)) reject(400, `${harness} cannot start in OpenShell yet; pick Folder or Worktree`);
        const pick = pickOf({ base, branch, worktreePath });
        if (Object.keys(pick).length && where !== "worktree") reject(400, "base, branch and worktreePath need place worktree");
        if (Object.keys(pick).length) {
          const root = taskRoot(project);
          if (!root) reject(409, "The project checkout is unavailable");
          const picked = await pickedWorktree(root, pick, env);
          if (picked.error) reject(400, picked.error);
        }
        const checked = checkPrompt(prompt);
        if (checked.error) reject(400, checked.error);
        const chosen = model === undefined || model === null || model === "" ? undefined : model;
        if (chosen !== undefined && (typeof chosen !== "string" || !(await models(cfg.stateDir, env, { peers: cfg.peers }) as Record<string, string[]>)[harness]?.includes(chosen))) {
          reject(400, "That model is not available for this harness");
        }
        // The dialogue's Agent / Ask / Plan pill; an unnamed mode is the harness's normal, editing one.
        const chosenMode = startMode === undefined || startMode === null || startMode === "" ? "agent" : startMode;
        if (typeof chosenMode !== "string" || !startModes(harness).includes(chosenMode)) reject(400, "That mode is not available for this harness");
        if (codeMode !== undefined && codeMode !== null && typeof codeMode !== "boolean") reject(400, "codeMode must be true or false");
        if (harness === "claude" && codeMode === true && (chosenMode !== "agent" || where === "openshell")) {
          reject(400, "Claude code mode requires Agent mode in a folder or worktree");
        }
        // --permission on a start: a Claude permission mode for this launch only (the same check as the runner's).
        const permissionChosen = permission === undefined || permission === null || permission === "" ? undefined : permission;
        if (permissionChosen !== undefined) {
          if (harness !== "claude") reject(400, "permission applies to Claude starts only");
          const named = claudePermissionFor(harness, cfg, env, { sandboxed: where === "openshell", setting: permissionChosen });
          if (named.error) reject(400, named.error);
          if (codeMode === true) reject(400, "A code-mode start runs supervised; drop permission or code mode");
          if (where === "openshell") reject(400, "An OpenShell start runs full-access; drop permission or pick folder or worktree");
        }
        if (Date.now() - lastStartAt < START_GAP_MS) reject(429, "Wait 10 seconds between starts");
        lastStartAt = Date.now();
        const threadTree = inThread?.worktree && inThread.worktree !== taskRoot(project) ? inThread.worktree : "";
        // Without a configured shared sandbox, OpenShell starts are runner-owned: one sandbox per project, commits landed on close.
        // The shared sandbox cannot mount a thread's worktree, so a start in a thread is runner-owned too.
        if (launch === startSession && where === "openshell" && (!openshellRunner(env) || threadTree)) {
          const result = await runner({ socket: runnerSocket(env), timeoutMs: 300_000 })
            .start({ project: name, harness, prompt: checked.text, place: "openshell", ...(threadTree ? { worktreePath: threadTree } : {}), system: false, ...(chosen !== undefined ? { model: chosen } : {}) })
            .catch(() => reject(503, "The session runner is unavailable"));
          // At a harness or model limit the runner queues the start; the session, and its thread claim, come when it opens.
          if (result.status === 202) return json(202, result.body);
          if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the start");
          await project.threads?.claim(result.body.session, { thread: inThread, prompt: checked.text });
          return json(201, result.body);
        }
        // Codex, Cursor and OpenCode agent starts are runner sessions: the chat and thread show their replies and failures, and Stop works.
        // pi is always a runner session: it has no CLI start argv at all, whatever codeMode says (its adapter ignores it).
        if (runnerStarts && launch === startSession && harness !== "claude" && chosenMode === "agent" && (codeMode !== true || harness === "pi")) {
          const placed = threadTree ? { place: "worktree", worktreePath: threadTree } : { place: where, ...pick };
          const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
            .start({ project: name, harness, prompt: checked.text, ...placed, system: false, ...(chosen !== undefined ? { model: chosen } : {}) })
            .catch(() => reject(503, "The session runner is unavailable"));
          // At a harness or model limit the runner queues the start; the session, and its thread claim, come when it opens.
          if (result.status === 202) return json(202, result.body);
          if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the start");
          await project.threads?.claim(result.body.session, { thread: inThread, prompt: checked.text });
          return json(201, result.body);
        }
        if (launch === startSession && harness === "claude" && codeMode === true) {
          const result = await runner({ socket: runnerSocket(env), timeoutMs: 120_000 })
            .start({ project: name, harness, prompt: checked.text, place: where, permissionMode: "supervised", codeMode: true, system: false, ...pick, ...(chosen !== undefined ? { model: chosen } : {}) })
            .catch(() => reject(503, "The session runner is unavailable"));
          // At a harness or model limit the runner queues the start; the session, and its thread claim, come when it opens.
          if (result.status === 202) return json(202, result.body);
          if (result.status !== 201) reject(result.status, result.body.error || "The runner refused the start");
          await project.threads?.claim(result.body.session, { prompt: checked.text });
          return json(201, result.body);
        }
        const started: Json = await start(cfg, { harness, prompt: checked.text, env, place: where, mode: chosenMode, ...(inThread ? { origin: inThread.worktree } : {}), ...(Object.keys(pick).length ? { pick } : {}), ...(permissionChosen !== undefined ? { claudePermission: permissionChosen } : {}), ...(chosen !== undefined ? { model: chosen } : {}), ...(typeof codeMode === "boolean" ? { codeMode } : {}) });
        await project.threads?.claim(started.session, { thread: inThread, prompt: checked.text });
        return json(201, started);
      }
      // A queued message is already on the bus: the urgent marker makes the recipient's next hook poll at once.
      if (action === "nudge") {
        recipient(cfg, target, true);
        markUrgent(operator, target);
        return json(200, { status: "Sending at the agent's next tool call" });
      }
      if (action === "queue") {
        const peer = recipient(cfg, target, true);
        if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) reject(400, "Invalid message ID");
        const registered = listSessions(cfg).find(session => session.id === target);
        if (!registered) reject(409, "Queue actions require a locally registered session");
        const inbox = inboxOf(project, peer);
        await project.hub.open(inbox);
        await project.hub.open(project.receipts);
        const item = entries(project.hub.events, inbox, (item: Json) => item.id === id && item.to === target && queueEntry(item))[0];
        if (!item) reject(404, "Queued message unavailable");
        if (item.by && item.by !== by) reject(403, "Only the sender can change this message");
        if (project.reads.get(id)?.has(target)) reject(409, "The agent already read this message");
        let change: Json;
        if (queueAction === "edit") {
          if (typeof body !== "string" || !body.trim() || body.length > MAX_BODY_CHARS) reject(400, `Enter 1–${MAX_BODY_CHARS} characters`);
          change = { body: body.trim() };
        } else if (queueAction === "cancel") change = { cancelled: true };
        else if (queueAction === "steer") change = { urgent: true };
        else reject(400, "Unknown queue action");
        const session = target.split("#")[1];
        if (!await changeQueuedMessage({ ...cfg, peer, session }, id, change)) reject(409, "This message is no longer available to change");
        let outcome = {};
        if (change.urgent) {
          markUrgent(operator, target);
          const wake = wakeAgent(project, target, registered);
          const idleHost = wake.status === "online" && !runnerHeld(cfg, target) && idleUnreachable(registered, { env, cfg });
          outcome = idleHost ? { status: IDLE_UNREAD }
            : wake.status === "online" || wake.status === "queued" ? { status: "Queued for the agent’s next poll" }
            : wake;
        }
        broadcast();
        return json(200, outcome);
      }
      if (action === "dispose") {
        disposeSession(cfg, target);
        return json(200, { status: "Disposed", detail: target });
      }
      // Codex (app-server turn/interrupt) and OpenCode (its API); Claude and Cursor answer unsupported.
      if (action === "interrupt") {
        recipient(cfg, target, true);
        // The runner stops a turn of any harness it holds; outside it, only Codex and OpenCode take an interrupt.
        if (runnerHeld(cfg, target)) {
          const r = await runner({ socket: runnerSocket(env) }).interrupt(target).catch(() => reject(503, "The session runner is unavailable"));
          if (![200, 202].includes(r.status ?? 0)) reject(r.status ?? 502, r.body?.error || "The runner refused the interrupt");
          broadcast();
          return json(200, { status: "Interrupted", detail: target });
        }
        return json(200, await interrupt(listSessions(cfg).find(item => item.id === target)));
      }
      // End closes a runner-held session for good: its run stops and it takes no more messages.
      if (action === "end") {
        recipient(cfg, target, true);
        if (!runnerHeld(cfg, target)) reject(404, "Only a session the runner holds can be ended here");
        const r = await runner({ socket: runnerSocket(env) }).close(target).catch(() => reject(503, "The session runner is unavailable"));
        if (r.status !== 200) reject(r.status ?? 502, r.body?.error || "The runner refused to end the session");
        broadcast();
        return json(200, { status: "Ended", detail: target });
      }
      // A message starting with / is a command for the session, not chat; support is listed in web/lib/slash-commands.js.
      if (action === "command") {
        if (typeof command !== "string" || command.length > MAX_BODY_CHARS) reject(400, `Enter 1–${MAX_BODY_CHARS} characters`);
        const parsed = parseCommand(command);
        if (!parsed) reject(400, "Commands start with /name");
        // /afk is the sidebar switch typed in any chat: it sets every project's mode, not the session's.
        if (parsed.name === "afk") {
          const next = String(parsed.args ?? "").trim();
          if (!MODES.includes(next)) return json(200, { status: "failed", detail: "Use /afk on, /afk off or /afk quiet." });
          await setMode([...projects.values()].map(item => item.cfg), next, by);
          broadcast();
          return json(200, { status: "succeeded", detail: `AFK ${next} for ${projects.size} ${projects.size === 1 ? "project" : "projects"}.` });
        }
        recipient(cfg, target, true);
        const listed = listSessions(cfg).find(item => item.id === target);
        // An owned session's place decides whether /permission full-access is an OpenShell session's.
        const place = listed ? ownedRecord(cfg, listed.id)?.place : undefined;
        const session = listed && place ? { ...listed, place } : listed;
        // /compact compacts an owned session in place; every other command keeps its control path.
        const compact = parsed.name === "compact"
          ? async (peer: Json) => (await runnerCompact(peer.id, runner, env)) ?? control("compact", peer, { cfg })
          : (peer: Json) => control("compact", peer, { cfg });
        // /permission stores the next-start mode on the session; /team-permission asks the operator before writing team.dot.
        // The runner rewrites its owned record from memory, so a stored value never reaches a runner-owned session's wake.
        const askTeamPermission = (team: Json, mode: Json) => { const { done, ...reply }: { done?: Promise<string>; status: string; detail: string } = requestTeamPermission(cfg, team, mode, { env }); void done; return reply; };
        // /mode changes a runner-owned session's live mode; the runner applies the start checks again.
        const setSessionMode = async (peer: Json, mode: Json) => {
          if (!ownedRecord(cfg, peer.id)) throw new Error("/mode needs a runner-owned session; /permission sets a terminal Claude session's next start");
          const result = await runner({ socket: runnerSocket(env) }).setMode(peer.id, mode).catch(() => { throw new Error("The session runner is unavailable"); });
          if (result.status !== 200) throw new Error(result.body?.error || "The runner refused the mode change");
          broadcast();
          return result.body;
        };
        // /permission takes a runner mode or auto-afk (lib/slash.ts); a terminal Claude session stores Claude's name for it.
        const setPermission = async (peer: Json, mode: Json) => {
          if (!ownedRecord(cfg, peer.id)) {
            if (peer.harness !== "claude") throw new Error(`/permission changes a runner-owned ${peer.harness} session; a terminal one has no stored mode`);
            const claudeName = mode === "auto-afk" ? mode : Object.entries(CLAUDE_CLI_MODES).find(([, runnerMode]) => runnerMode === mode)?.[0];
            return setNextPermission(cfg, { id: peer.id, label: String(peer.id).split("#")[1] ?? "", value: claudeName ?? mode });
          }
          // A runner-owned session changes now; auto-afk resolves as a start would (supervised while AFK is on).
          const resolved = mode === "auto-afk" ? claudePermissionFor("claude", cfg, env, { setting: mode }) : null;
          const live = resolved ? (resolved.flag ? runnerModeOfClaude(resolved.flag) : "supervised") : mode;
          return { live: (await setSessionMode(peer, live)).permissionMode ?? live };
        };
        // /model switches a runner-owned session's model through the runner; a terminal session has no route to its model.
        const setSessionModel = async (peer: Json, model: string) => {
          if (!ownedRecord(cfg, peer.id)) throw new Error(`This ${peer.harness} session runs outside temmo; start it from temmo to switch models`);
          const result = await runner({ socket: runnerSocket(env) }).setModel(peer.id, model).catch(() => { throw new Error("The session runner is unavailable"); });
          if (result.status !== 200) throw new Error(result.body?.error || "The runner refused the model switch");
          broadcast();
          return result.body;
        };
        return json(200, await slashCommand(session, parsed, { compact, setPermission, setMode: setSessionMode, setModel: setSessionModel, askTeamPermission }));
      }
      if (action === "model") {
        const harness = recipient(cfg, target, true);
        if (harness !== "claude" || !ownedRecord(cfg, target)) reject(404, "Select a runner-owned Claude session");
        const result = await runner({ socket: runnerSocket(env) }).setModel(target, model)
          .catch(() => reject(503, "The session runner is unavailable"));
        if (result.status !== 200) reject(result.status, result.body.error || "The runner refused the model switch");
        broadcast();
        return json(200, result.body);
      }
      if (action === "compact" || action === "wake") {
        recipient(cfg, target, true);
        const session = listSessions(cfg).find(item => item.id === target);
        // Wake on a runner-held harness marked offline is its restart.
        if (action === "wake" && runnerHeld(cfg, target) && downReason(ownedRecord(cfg, target))) {
          const r = await runner({ socket: runnerSocket(env) }).restart(target).catch(() => reject(503, "The session runner is unavailable"));
          if (r.status !== 200) reject(r.status ?? 502, r.body?.error || "The runner refused the restart");
          broadcast();
          return json(200, { status: "Restarting", detail: "Queued messages go to the restarted session" });
        }
        if (action === "wake") return json(200, wakeAgent(project, target, session));
        // The runner owns the harness trigger for a session it started; a terminal session falls back to controls.
        return json(200, (await runnerCompact(target, runner, env)) ?? await control("compact", session, { cfg }));
      }
      if (typeof body !== "string" || (!body.trim() && !attachment) || body.length > MAX_BODY_CHARS) reject(400, `Enter 1–${MAX_BODY_CHARS} characters`);
      if (action === "reply" || question !== undefined) {
        if (attachment) reject(400, "Question replies require text");
        if (typeof question !== "string" || !/^[a-f0-9]{12}$/.test(question) || (target && target !== "all")) reject(400, "Invalid question");
        const reply = `reply ${question} ${body.trim()}`;
        if (body.trim().length > 2000 || Buffer.byteLength(reply) > MESSAGE_MAX_BYTES) reject(400, "Reply exceeds the size limit");
        await publishDecision(project, question, reply, by);
        return json(201, { sent: true });
      }
      recipient(cfg, target);
      const reply = replyTo === undefined || replyTo === null || replyTo === "" ? null : replyQuote(replyTo, body, quote);
      const text = reply?.quoted ? reply.body : body.trim();
      const { tagged, destinations } = messageDestinations(text, target,
        action === "send" && project.tasks ? () => project.tasks.list() : null);
      const [primary] = destinations;
      // A post tagged only @harness:model starts sessions; it names nobody running, so no running session takes it.
      const startOnly = !attachment && !hosted && action === "send" && !reply?.quoted && destinations.size === 1 && primary === "all"
        && startOnlyMentions(text, cfg.peers, [...Object.keys(listTeams(cfg, env)), ...Object.keys(listPatterns(cfg, env))]);
      const notes: string[] = [];
      let wake;
      let channelSent: Set<string> | null = null;
      let broadcastId: string | undefined;
      try {
        if (urgent !== undefined && typeof urgent !== "boolean") reject(400, "urgent must be true or false");
        if (!reply?.quoted && replyTo !== undefined && replyTo !== null && replyTo !== ""
          && (typeof replyTo !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(replyTo))) reject(400, "Invalid reply ID");
        for (const to of destinations) recipient(cfg, to);
        if (action === "send") {
          if (sendAnyway !== undefined && typeof sendAnyway !== "boolean") reject(400, "sendAnyway must be true or false");
          if (!hosted && !sendAnyway && [...destinations].some(to => to.includes("#"))) {
            const held = await Promise.all(listSessions(cfg).filter(session => destinations.has(session.id))
              .map(session => hasDraft(session, { env })));
            if (held.some(Boolean)) return json(200, { sent: false, draftHeld: true });
          }
        }
        const sender = action === "send" ? operator : cfg;
        // An operator message sent in a thread carries its id (docs/threads.md).
        const thread = action === "send" && input.thread ? input.thread : undefined;
        if (thread !== undefined && (typeof thread !== "string" || !THREAD_ID.test(thread))) reject(400, "Invalid thread");
        if (input.channel !== undefined && typeof input.channel !== "boolean") reject(400, "channel must be true or false");
        // A composer post in an open thread goes to everyone listening there (docs/threads.md "Thread channels"); #task tags keep their owners.
        if (thread && input.channel === true && !tagged.length) {
          const envelopeReply = reply?.replyTo ? { replyTo: reply.replyTo } : (!reply?.quoted && typeof replyTo === "string" && replyTo ? { replyTo } : {});
          const posted = await sendToThread(operator, `thread:${thread}`, text, { ...(project.threads?.channels ? { client: project.threads.channels } : {}), onPublished: project.hub.record, onPost: project.hub.record, attachment, urgent: urgent === true, ...envelopeReply, ...(by ? { by } : {}) });
          channelSent = new Set(posted.delivered);
          notes.push(`Thread: ${posted.delivered.length} listening`);
          // The session the operator is reading always gets the post, once, even when it muted the thread (docs/threads.md).
          if (readerCopy(target, channelSent)) {
            await sendMessage(operator, target, text, { threadId: thread, channelOf: posted.id, operatorThread: true, onPublished: project.hub.record, attachment, urgent: urgent === true, ...envelopeReply, ...(by ? { by } : {}) });
            channelSent.add(target);
            notes.push("To " + target);
          }
          // Every recipient wakes as a direct message would wake it: offline sessions resume, running ones read it at their next turn.
          const registered = listSessions(cfg);
          for (const to of channelSent) {
            const result = wakeAgent(project, to, registered.find(item => item.id === to));
            if (to === target) wake = result;
          }
        } else for (const to of destinations) {
          const direct = action === "send" && to.includes("#");
          const envelopeReply = reply?.replyTo && (to === target || destinations.size === 1) ? { replyTo: reply.replyTo }
            : (!reply?.quoted && replyTo !== undefined && replyTo !== null && replyTo !== "" && to === target ? { replyTo } : {});
          const published = await sendMessage(sender, to, text, { onPublished: project.hub.record, operatorThread: direct, attachment, urgent: urgent === true, ...(startOnly && to === primary ? { startOnly: true } : {}), ...(thread ? { threadId: thread } : {}), ...envelopeReply, ...(by && sender.peer === "operator" ? { by } : {}) });
          if (to === "all" && typeof published?.id === "string") broadcastId = published.id;
          if (direct) {
            const result = wakeAgent(project, to, listSessions(cfg).find(item => item.id === to));
            if (destinations.size === 1) wake = result;
          }
          if (tagged.length) notes.push(to === "all" ? "Project chat" : "To " + to);
        }
      } catch (err: Json) {
        if (err.message.includes("-byte wire limit")) reject(400, err.message);
        throw err;
      }
      const confirmed = { sent: true, ...(reply?.quoted ? { quoted: true } : {}), ...(wake ? { wake } : {}) };
      const result = () => notes.length ? { ...confirmed, status: "Sent", detail: notes.join(" · ") } : confirmed;
      if (hosted || action !== "send") return json(201, result());
      const complete = async () => {
        notes.push(...await routeMentions(project, text, primary, by, channelSent ?? destinations, attachment, broadcastId, input.thread));
        return result();
      };
      if (request.headers.get("accept") === SEND_CONFIRMATION) {
        return sentStream(result(), () => complete().catch(error => {
          notes.push("Mention delivery failed: " + failure(error, "mentions").message);
          return result();
        }));
      }
      return json(201, await complete());
    } catch (err: Json) {
      const { status, message } = failure(err, action);
      return json(status, { error: message });
    }
  }

  // GET key, POST/DELETE subscribe, POST test: the browser's push subscription and a test notification.
  async function pushApi(request: Request, action: Json) {
    try {
      caller(request);
      if (!PUSH_ACTIONS.includes(action)) reject(404, "Unknown route");
      if (!notifier) reject(404, "Notifications are not configured");
      if (action === "key") {
        if (request.method !== "GET") reject(405, "Method not allowed");
        return json(200, { publicKey: notifier.publicKey() });
      }
      if (!(action === "subscribe" ? ["POST", "DELETE"] : ["POST"]).includes(request.method)) reject(405, "Method not allowed");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      const { subscription, endpoint } = await payload(request);
      if (action === "subscribe" && request.method === "POST") {
        notifier.subscribe(subscription);
        return json(201, { subscribed: true });
      }
      if (typeof endpoint !== "string" || !endpoint) reject(400, "Endpoint required");
      if (action === "subscribe") return json(200, { removed: notifier.unsubscribe(endpoint) });
      if (!notifier.subscriptions().some((item: Json) => item.endpoint === endpoint)) reject(404, "This browser is not subscribed");
      const result = await notifier.send({ title: "Temmo test", body: "Notifications reach this device.", tag: "test", url: "/", important: false } as Notice, { endpoint });
      return json(result.sent ? 201 : 502, result.sent ? { sent: true } : { error: "The push service did not accept the test" });
    } catch (err: Json) {
      const { status, message } = failure(err, "push/" + action);
      return json(status, { error: message });
    }
  }

  /**
   * Serves an attachment that appears in a loaded project's history; anything else is 404.
   * Images come from chat topics; text/plain comes only from the activity topic (a large tool result).
   * The first request downloads the file into the shared local cache; later ones read it from disk, so
   * each attachment is downloaded once, however many tabs, reloads or devices ask.
   */
  async function file(name: Json, request: Request) {
    if (auth && !(request && auth.user(request))) return json(401, { error: "Sign in with GitHub" });
    const text = TEXT_FILE.test(name);
    if (!text && !FILE_NAME.test(name)) return new Response("Not found", { status: 404 });
    for (const project of projects.values()) {
      const topics = text ? [project.activity] : [project.topic, ...project.inboxes.values()];
      const found = topics.some(topic => project.hub.history.events(topic).some((event: Json) => attachmentOf(event, { text })?.file === name));
      if (!found) continue;
      let cached = cachedAttachment(project.cfg, name);
      if (!cached) {
        cached = await ensureAttachment(project.cfg, name, { signal: request?.signal })
          .catch(() => null);
      }
      if (!cached) return new Response("Attachment unavailable", { status: 502 });
      const headers = {
        "content-type": cached.type, "cache-control": hosted ? "no-store" : "private, max-age=3600",
        "x-content-type-options": "nosniff", "content-disposition": "inline",
        "content-length": String(cached.size),
        ...(text ? { "content-security-policy": "sandbox; default-src 'none'" } : {}),
      };
      // A HEAD or a conditional request needs no body; send the same headers with no read.
      if (request?.method === "HEAD") return new Response(null, { headers });
      const ifNoneMatch = request?.headers?.get?.("if-none-match");
      const etag = `"${name}-${cached.size}"`;
      if (ifNoneMatch === etag) return new Response(null, { status: 304, headers: { ...headers, etag } });
      return new Response(readAttachmentFile(cached) as Uint8Array<ArrayBuffer>, { headers: { ...headers, etag } });
    }
    return new Response("Not found", { status: 404 });
  }

  // Read-only Harness² lesson library of one project, most-reinforced first per harness. Sign-in applies as to the event stream.
  function lessons(request: Request) {
    try {
      caller(request);
      const { cfg } = projectFor(new URL(request.url).searchParams.get("project"));
      const library = readProjectLessons(cfg.stateDir, cfg.project);
      const harnesses = Object.keys(library).sort().map((harness) => ({ harness, lessons: rankLessons(library[harness]) }));
      return json(200, { project: cfg.project, harnesses });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // GET: the concurrency limits from defaults.json (lib/concurrency.ts) and the starts waiting in the runner's start queue
  // (null when the runner does not answer). PUT {concurrency}: replaces only that key, with the checks of the other
  // operator writes (sign-in, not hosted, same origin, JSON), a backup and an atomic write.
  async function concurrency(request: Request) {
    try {
      caller(request);
      if (request.method === "GET") return json(200, { ...concurrencyView(env), queued: await queuedStarts() });
      if (request.method !== "PUT") reject(405, "Method not allowed");
      if (hosted) reject(403, "Editing defaults.json is unavailable in hosted mode");
      assertSameOrigin(request, allowedOrigin);
      if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") reject(415, "JSON required");
      const { concurrency: value } = await payload(request);
      const written = writeConcurrency(value, env);
      return json(200, { ...concurrencyView(env), queued: await queuedStarts(), backup: written.backup });
    } catch (err: Json) {
      if (err instanceof ConcurrencyWriteError) return json(err.status, { error: err.message, problems: err.problems });
      return json(err.status || 400, { error: err.message });
    }
  }

  // DELETE ?id=<queued start id>: cancels one waiting start in the runner's start queue, with the checks of the other
  // operator writes; answers the concurrency view with the queue as it is now.
  async function startQueue(request: Request) {
    try {
      caller(request);
      if (request.method !== "DELETE") reject(405, "Method not allowed");
      if (hosted) reject(403, "Cancelling a start is unavailable in hosted mode");
      assertSameOrigin(request, allowedOrigin);
      const id = new URL(request.url).searchParams.get("id") ?? "";
      if (!/^start-queue-[0-9a-f-]{36}$/.test(id)) reject(400, "Invalid queued start id");
      const result = await runner({ socket: runnerSocket(env) }).cancelQueued(id).catch(() => reject(503, "The session runner is unavailable"));
      if (result.status !== 200) reject(result.status, result.body?.error || "The runner refused the cancel");
      return json(200, { ...concurrencyView(env), queued: await queuedStarts() });
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  // The runner's waiting starts, oldest first; null when the runner is down or answers otherwise.
  async function queuedStarts(): Promise<Json[] | null> {
    let reply;
    try { reply = await runner({ socket: runnerSocket(env) }).queuedStarts(); } catch { return null; }
    return reply?.status === 200 && Array.isArray(reply.body?.starts) ? reply.body.starts : null;
  }

  // Read-only runner schedules; ?runs=<name> returns that schedule's latest runs. Sign-in applies as to the event stream.
  async function schedules(request: Request) {
    try {
      caller(request);
      const name = new URL(request.url).searchParams.get("runs");
      if (name === null) return json(200, await readSchedules({ socket: runnerSocket(env) }));
      if (!SCHEDULE_NAME.test(name)) reject(400, "Invalid schedule name");
      return json(200, await readScheduleRuns(name, { env, socket: runnerSocket(env) }));
    } catch (err: Json) {
      return json(err.status || 400, { error: err.message });
    }
  }

  return {
    auth: authApi,
    events,
    schedules,
    lessons,
    concurrency,
    startQueue,
    reviewDiff,
    threadDiff,
    refs,
    file,
    handle,
    land: landApi,
    push: pushApi,
    /** Adds every enabled config not yet watched (auto-joined repos); returns how many were added. */
    refresh(list: Json) {
      return list.filter((item: Json) => item.enabled && addProject(item)).length;
    },
    close() {
      closed = true;
      // Ending each stream lets the HTTP server's close finish: next start waits on open connections at SIGTERM.
      for (const client of [...clients]) {
        client.write = () => {};
        client.end?.();
      }
      clients.clear();
      clearTimeout(pushTimer ?? undefined);
      for (const project of projects.values()) {
        project.watcher.close();
        project.unwatchTasks();
        project.threads?.close();
      }
      for (const hub of hubs.values()) hub.close();
      runTerminal.close();
    },
  };
}

// Process-wide instance shared by every route bundle; tests may install their own first.
export function ui() {
  if (!shared[INSTANCE]) {
    const auth = createAuth({ dir: configDir(process.env), stateDir: stateDir(process.env), origin: process.env.TEMMO_UI_ORIGIN });
    if (auth?.hosted) {
      shared[INSTANCE] = createHostedUi({
        auth, projects: loadProjects(process.env, { host: "operator" }),
        stateDir: stateDir(process.env), origin: process.env.TEMMO_UI_ORIGIN, createUi,
      });
      return shared[INSTANCE];
    }
    // The UI posts with the operator token, so the bus stamps the operator's messages verified (lib/operator-token.ts).
    const listed = withOperatorToken(loadProjects(process.env, { host: "operator" }));
    const projects: Json[] = listed.length ? listed
      : withOperatorToken([loadConfig(process.env, { cwd: process.env.TEMMO_UI_WORKSPACE || process.cwd(), host: "operator" })]);
    // VAPID subject: the UI's HTTPS origin, or a mailto: placeholder without one.
    const push = createPush({ dir: join(projects[0].stateDir, "push"), subject: process.env.TEMMO_UI_ORIGIN || "mailto:temmo@localhost.invalid" });
    const instance = createUi({ projects, allowedOrigin: process.env.TEMMO_UI_ORIGIN, push, auth, runnerStarts: true });
    // Repos that auto-join after start-up appear within one refresh interval.
    setInterval(() => instance.refresh(withOperatorToken(loadProjects(process.env, { host: "operator" }))), REFRESH_MS).unref();
    shared[INSTANCE] = instance;
    // Pushes direct messages into Codex, OpenCode and Claude sessions; it stands down while the runner delivers.
    // TEMMO_DISPATCH=off turns it off.
    if (process.env.TEMMO_DISPATCH !== "off") {
      const dispatcher = createDispatcher({ projects: () => loadProjects(process.env, { host: "operator" }).filter(item => item.enabled), skip: runnerUp });
      dispatcher.start();
    }
  }
  return shared[INSTANCE];
}

export function installUi(instance: Json) {
  shared[INSTANCE] = instance;
  return instance;
}
