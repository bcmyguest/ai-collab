/**
 * Session-end reflector (Harness² Phase 1, docs/harness-improvement.md): a digest of a finished session's
 * transcript goes to a cheap model, which posts at most a few lessons per session, each citing its observation.
 * Lessons land in the project's harness lesson library (lib/lessons.ts). Evidence rule: no observation, no
 * lesson; a thin session writes nothing. The runner sweeps ended sessions on a schedule (runner/main.mjs);
 * `temmo reflect run` does one sweep by hand.
 */
import { execFile } from "node:child_process";
import { closeSync, globSync, openSync, readFileSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { autoDefaults, isValidName, listProjects, loadProjects, stateDir } from "./config.ts";
import type { Cfg } from "./messaging.ts";
import { sessionActivity } from "./session-activity.ts";
import { DETAIL_MAX, openTasks, TITLE_MAX } from "./tasks.ts";
import { argv, cursorBinary, FALLBACK_MODEL, formatHarnessModel, isHarness, parseHarnessModel, type Harness } from "./harness.ts";
import { claudeConfigDir } from "./claude-socket.ts";
import {
  cleanLesson, lessonKey, lessonsDir, markPromoted, rankLessons, readLessons, readProjectLessons, reinforceLessons, storeLessons, LESSONS_PER_SESSION, NOTE_TAG, type Lesson,
} from "./lessons.ts";
import { cleanName, listSessions } from "./sessions/registry.ts";
import { childEnv } from "./sessions/launch.ts";
import { logSurfaceEdit, readSurfaceLog, recentSurfaceEdits, type SurfaceLogEntry } from "./harness-surface.ts";
import { updateJson } from "./store.ts";
import { classifyEnding, type FailureClass } from "./failure-taxonomy.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- transcript JSONL entries and model replies are untyped JSON
type Json = any;
type ExecResult = { code: number | null; stdout: string; stderr: string };
export type ExecFn = (file: string, argv: string[], options: { env: NodeJS.ProcessEnv; cwd: string }) => Promise<ExecResult>;
type ReflectModel = { harness: Harness; model: string };
export type ReflectOutcome = { status: "stored" | "reinforced" | "no-lessons" | "no-transcript" | "failed"; added: number; reinforced?: number; detail?: string };
type Log = (line: string) => void;

/** Total digest size handed to the model. */
export const DIGEST_MAX_CHARS = 20_000;
/** Per-line caps inside the digest: an operator prompt, an assistant line, an error excerpt, the closing text. */
const USER_LINE_MAX = 500;
const ASSISTANT_LINE_MAX = 200;
const ERROR_LINE_MAX = 300;
const CLOSING_MAX = 1_200;
/** Transcripts are read whole up to this size; a bigger one contributes its head and its tail. */
const TRANSCRIPT_MAX_BYTES = 16 * 1024 * 1024;
// A local model (Halogen through OpenCode) takes 60-100 s on a full digest, more while other sessions share the GPU.
const REFLECT_TIMEOUT_MS = 240_000;
/** Registry events that mark a session end: the runner's own, and the harness SessionEnd hook. */
export const ENDED_EVENTS = new Set(["ended", "SessionEnd"]);

// A session on the shared `opencode serve` gets no SessionEnd until it is deleted: its last turn's Stop, once the
// registry calls it offline (idle past the shared-process window), is its end.
function hasEnded(session: Json): boolean {
  if (session.online) return false;
  return ENDED_EVENTS.has(session.event || "") || (session.harness === "opencode" && session.event === "Stop");
}
/** Only sessions that ended within this window are reflected; an old backlog is left alone. */
export const END_WINDOW_MS = 24 * 3_600_000;
/** Library entries the brief lists for reinforcement, most-reinforced first. */
const LIBRARY_IN_BRIEF = 20;
/** Sessions one sweep reflects at most, oldest end first. */
export const SWEEP_LIMIT = 3;
/** A session whose reflection keeps failing is retried this many times per end, then left alone. */
const MAX_TRIES = 3;
/** The sweep tick's checkpointed step name; also the schedule's firstStep. */
export const SWEEP_STEP = "reflect.sweep";
export const DEFAULT_EVERY_MINUTES = 15;

const truthy = (value: unknown) => /^(1|true|on|yes)$/i.test(String(value ?? "").trim());
const falsy = (value: unknown) => /^(0|false|off|no)$/i.test(String(value ?? "").trim());

/** The reflector is on unless defaults.json sets reflect false or TEMMO_REFLECT names off. */
export function reflectEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TEMMO_REFLECT !== undefined && env.TEMMO_REFLECT !== "") return !falsy(env.TEMMO_REFLECT);
  return autoDefaults(env)?.reflect !== false;
}

/** The sweep interval in ms: defaults.json reflectEveryMinutes (1..1440), else 15. */
export function reflectEveryMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = autoDefaults(env)?.reflectEveryMinutes;
  const minutes = Number.isSafeInteger(raw) && raw >= 1 && raw <= 1_440 ? raw : DEFAULT_EVERY_MINUTES;
  return minutes * 60_000;
}

/** The reflecting model: TEMMO_REFLECT_MODEL, else defaults.json reflectModel, else the configured Cursor model, else the house cheap default. */
export function reflectModel(env: NodeJS.ProcessEnv = process.env): ReflectModel {
  const raw = String(env.TEMMO_REFLECT_MODEL || autoDefaults(env)?.reflectModel || formatHarnessModel(cursorReflectModel(env))).trim();
  const [harness] = raw.split(":");
  if (!isHarness(harness)) return { harness: "cursor", model: FALLBACK_MODEL };
  return parseHarnessModel(raw) ?? { harness, model: "" };
}

function cursorReflectModel(env: NodeJS.ProcessEnv): ReflectModel {
  const cursor = autoDefaults(env)?.models?.cursor;
  return { harness: "cursor", model: typeof cursor === "string" && cursor.trim() ? cursor.trim() : FALLBACK_MODEL };
}

// The reflector only reads its brief: Cursor's ask mode and OpenCode's plan agent keep it from editing files or
// running commands. Other harnesses never reflect.
const READ_ONLY_ARGS: Partial<Record<Harness, string[]>> = { cursor: ["--mode", "ask"], opencode: ["--agent", "plan"] };

/**
 * The model a failed reflection retries on once (a local model server that is down, or a Cursor plan out of usage,
 * would otherwise spend the session's tries): the configured Cursor model, else the first defaults.json fallbacks
 * entry that can reflect read-only. Null when none differs from reflectModel, or when defaults.json sets
 * reflectFallback false to keep digests off any other model.
 */
export function reflectFallback(env: NodeJS.ProcessEnv = process.env): ReflectModel | null {
  const defaults = autoDefaults(env);
  if (defaults?.reflectFallback === false) return null;
  const chosen = reflectModel(env);
  const chain: ReflectModel[] = Array.isArray(defaults?.fallbacks) ? defaults.fallbacks.flatMap((raw: unknown) => {
    const parsed = typeof raw === "string" ? parseHarnessModel(raw.trim()) : null;
    return parsed ? [parsed] : [];
  }) : [];
  return [cursorReflectModel(env), ...chain].find((m) => READ_ONLY_ARGS[m.harness] && !(m.harness === chosen.harness && m.model === chosen.model)) ?? null;
}

// ---------- transcript digests ----------

const safeId = (id: unknown): string => (typeof id === "string" && /^[\w.-]{1,128}$/.test(id) ? id : "");
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}...` : text);
const oneLine = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim();

// The file whole, or its head and tail joined when it is huge; a digest of a long session keeps both ends.
function readCapped(file: string): string {
  try {
    const size = statSync(file).size;
    if (size <= TRANSCRIPT_MAX_BYTES) return readFileSync(file, "utf8");
    const head = Buffer.alloc(4 * 1024 * 1024);
    const tail = Buffer.alloc(12 * 1024 * 1024);
    const fd = openSync(file, "r");
    try {
      readSync(fd, head, 0, head.length, 0);
      readSync(fd, tail, 0, tail.length, size - tail.length);
    } finally {
      closeSync(fd);
    }
    return `${head.toString("utf8")}\n[transcript trimmed]\n${tail.toString("utf8")}`;
  } catch {
    return "";
  }
}

const parseLine = (line: string): Json | null => { try { return JSON.parse(line); } catch { return null; } };

/** The Claude transcript of a session: its launch-cwd project dir first, else any project dir holding it. */
export function claudeTranscriptFile(nativeId: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const id = safeId(nativeId);
  if (!id) return "";
  const dir = join(claudeConfigDir(env), "projects");
  const direct = join(dir, cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
  if (statSync(direct, { throwIfNoEntry: false })?.isFile()) return direct;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return ""; }
  for (const name of names) {
    const found = join(dir, name, `${id}.jsonl`);
    if (statSync(found, { throwIfNoEntry: false })?.isFile()) return found;
  }
  return "";
}

/** The Codex rollout of a session: the file under CODEX_HOME/sessions whose name carries the id. */
export function codexTranscriptFile(nativeId: string, env: NodeJS.ProcessEnv = process.env): string {
  const id = safeId(nativeId);
  if (!id) return "";
  const home = env.CODEX_HOME || join(env.HOME || "", ".codex");
  try {
    for (const file of globSync(join(home, "sessions/**/*.jsonl"))) {
      if (String(file).includes(id)) return String(file);
    }
  } catch { /* no sessions dir yet */ }
  return "";
}

/** The Cursor agent transcript of a session: ~/.cursor/projects/<cwd slug>/agent-transcripts first, else any project's. */
export function cursorTranscriptFile(nativeId: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const id = safeId(nativeId);
  if (!id) return "";
  const dir = join(env.HOME || "", ".cursor", "projects");
  const inProject = (name: string) => [join(dir, name, "agent-transcripts", id, `${id}.jsonl`), join(dir, name, "agent-transcripts", `${id}.jsonl`)]
    .find((file) => statSync(file, { throwIfNoEntry: false })?.isFile()) ?? "";
  const slug = cwd.replace(/^\/+/, "").replace(/[^a-zA-Z0-9]+/g, "-");
  const direct = slug ? inProject(slug) : "";
  if (direct) return direct;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return ""; }
  for (const name of names) {
    const found = inProject(name);
    if (found) return found;
  }
  return "";
}

type DigestEvent = { kind: "user" | "assistant" | "tool" | "error"; text: string };

// user and error lines always survive; assistant lines fill from the newest backward; the last one is the outcome.
function renderDigest(events: DigestEvent[], maxChars: number, lastAssistant = ""): string {
  const closing = lastAssistant ? `final assistant text: ${lastAssistant}` : "";
  const body = renderEvents(events, Math.max(0, maxChars - closing.length - 1));
  if (!closing || body.includes(lastAssistant.slice(0, 80))) return body;
  return (body ? `${body}\n${closing}` : closing).slice(0, maxChars);
}

function renderEvents(events: DigestEvent[], maxChars: number): string {
  const indexOf = new Map<DigestEvent, number>();
  events.forEach((event, i) => indexOf.set(event, i));
  const kept: DigestEvent[] = [];
  let used = 0;
  for (const event of events) {
    if (event.kind === "user" || event.kind === "error") {
      kept.push(event);
      used += event.text.length + 1;
    }
  }
  const extra: DigestEvent[] = [];
  for (const event of [...events].reverse()) {
    if (event.kind !== "assistant" && event.kind !== "tool") continue;
    if (used + event.text.length + 1 > maxChars) break;
    extra.push(event);
    used += event.text.length + 1;
  }
  const merged = [...kept, ...extra].sort((a, b) => (indexOf.get(a) ?? 0) - (indexOf.get(b) ?? 0));
  const prefix: Record<DigestEvent["kind"], string> = { user: "operator: ", assistant: "assistant: ", tool: "tool: ", error: "tool error: " };
  return merged.map((e) => prefix[e.kind] + e.text).join("\n").slice(0, maxChars);
}

const LESSON_NOTE = new RegExp(`<${NOTE_TAG}>[\\s\\S]*?</${NOTE_TAG}>`, "g");
// The session-start context a hook or plugin appends to a prompt as plain lines (lib/mode.ts, lib/format.ts,
// lib/family.ts, lib/blocked.ts). Relayed operator answers and peer messages also start with [temmo] and stay.
const SESSION_CONTEXT = /^\[(?:temmo|ai-collab)\] (?:Operator AFK mode is|Your sender identity is|To hand work to another agent|Native subagents run|You were started by the agent|When auto mode or a hook blocks)[^\n]*$/gm;
// The lesson note a start appended and the session-start context: the reflector reads neither as the operator's words.
const stripInjected = (text: unknown): string => String(text ?? "").replace(LESSON_NOTE, " ").replace(SESSION_CONTEXT, " ");

// A user text block minus what the harness injects (reminders, hook context, slash-command wrappers).
function operatorText(text: unknown): string {
  const stripped = stripInjected(text).replace(/<(system-reminder|task-notification|local-command-stdout|local-command-caveat|command-message|command-name)>[\s\S]*?<\/\1>/g, " ")
    .replace(/\[Request interrupted by user[^\]]*\]/g, " ");
  return oneLine(stripped);
}

/** Claude Code transcript lines: operator prompts, assistant text, tool calls, and tool failures. */
export function digestClaudeText(text: string, maxChars = DIGEST_MAX_CHARS): string {
  const events: DigestEvent[] = [];
  let lastAssistant = "";
  for (const line of text.split("\n")) {
    const entry = parseLine(line);
    // api-request-blob entries replay whole requests; meta and compact-summary entries are harness text.
    if (!entry || (entry.type !== "user" && entry.type !== "assistant") || entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true) continue;
    const message = entry.message;
    if (!message || typeof message !== "object") continue;
    const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
    if (message.role === "user") {
      for (const block of blocks) {
        const typed = block?.type === "text" ? operatorText(block.text) : "";
        if (typed) events.push({ kind: "user", text: clip(typed, USER_LINE_MAX) });
        if (block?.type === "tool_result" && block.is_error === true) {
          const body = Array.isArray(block.content) ? block.content.map((c: Json) => oneLine(c?.text)).filter(Boolean).join(" ") : oneLine(block.content);
          if (body) events.push({ kind: "error", text: clip(body, ERROR_LINE_MAX) });
        }
      }
    } else if (message.role === "assistant") {
      for (const block of blocks) {
        if (block?.type === "text" && oneLine(block.text)) {
          const line2 = clip(oneLine(block.text), ASSISTANT_LINE_MAX);
          events.push({ kind: "assistant", text: line2 });
          lastAssistant = clip(oneLine(block.text), CLOSING_MAX);
        } else if (block?.type === "tool_use") {
          const input = block.input ?? {};
          const detail = oneLine(input.command ?? input.file_path ?? input.pattern ?? input.path ?? "");
          events.push({ kind: "tool", text: clip(detail ? `${block.name} ${detail}` : String(block.name ?? "tool"), ASSISTANT_LINE_MAX) });
        }
      }
    }
  }
  return renderDigest(events, maxChars, lastAssistant);
}

// Cursor wraps the typed prompt in <user_query> beside injected context (timestamp, reminders, attached files).
function cursorOperatorText(text: unknown): string {
  const raw = stripInjected(text);
  const query = raw.match(/<user_query>([\s\S]*?)<\/user_query>/);
  if (query) return oneLine(query[1]);
  return oneLine(raw.replace(/<([a-z_]+)>[\s\S]*?<\/\1>/g, " "));
}

/** Cursor agent transcript lines: operator prompts and assistant text (Cursor logs no tool calls there). */
export function digestCursorText(text: string, maxChars = DIGEST_MAX_CHARS): string {
  const events: DigestEvent[] = [];
  let lastAssistant = "";
  for (const line of text.split("\n")) {
    const entry = parseLine(line);
    if (!entry || (entry.role !== "user" && entry.role !== "assistant")) continue;
    const content = entry.message?.content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    for (const block of blocks) {
      if (block?.type !== "text") continue;
      if (entry.role === "user") {
        const typed = cursorOperatorText(block.text);
        if (typed) events.push({ kind: "user", text: clip(typed, USER_LINE_MAX) });
      } else if (oneLine(block.text)) {
        events.push({ kind: "assistant", text: clip(oneLine(block.text), ASSISTANT_LINE_MAX) });
        lastAssistant = clip(oneLine(block.text), CLOSING_MAX);
      }
    }
  }
  return renderDigest(events, maxChars, lastAssistant);
}

/** Codex rollout lines: user and agent messages, shell commands, and failed commands with their output. */
export function digestCodexText(text: string, maxChars = DIGEST_MAX_CHARS): string {
  const events: DigestEvent[] = [];
  let lastAssistant = "";
  const entries = text.split("\n").map(parseLine);
  const items = entries.some((entry) => entry?.payload?.type === "item_completed");
  for (const entry of entries) {
    const payload = entry?.payload;
    if (!payload || typeof payload !== "object") continue;
    if (items) {
      const item = payload.type === "item_completed" ? payload.item : null;
      const said = Array.isArray(item?.content) ? oneLine(item.content.map((c: Json) => c?.text ?? "").join(" ")) : "";
      if (item?.type === "UserMessage" && oneLine(stripInjected(said))) events.push({ kind: "user", text: clip(oneLine(stripInjected(said)), USER_LINE_MAX) });
      else if (item?.type === "AgentMessage" && said) {
        events.push({ kind: "assistant", text: clip(said, ASSISTANT_LINE_MAX) });
        lastAssistant = clip(said, CLOSING_MAX);
      } else if (item?.type === "CommandExecution") {
        const command = oneLine(Array.isArray(item.command) ? item.command.at(-1) : item.command);
        if (item.status === "failed" || (item.exit_code !== undefined && Number(item.exit_code) !== 0)) {
          events.push({ kind: "error", text: clip(`${command} -> exit ${item.exit_code}: ${oneLine(item.aggregated_output)}`, ERROR_LINE_MAX) });
        } else if (command) events.push({ kind: "tool", text: clip(`shell ${command}`, ASSISTANT_LINE_MAX) });
      } else if (item?.type === "McpToolCall" && item.tool) {
        events.push({ kind: item.result?.isError === true || item.status === "failed" ? "error" : "tool", text: clip(`${item.server}.${item.tool}`, ASSISTANT_LINE_MAX) });
      }
      continue;
    }
    if (payload.type === "user_message" && oneLine(stripInjected(payload.message))) events.push({ kind: "user", text: clip(oneLine(stripInjected(payload.message)), USER_LINE_MAX) });
    else if (payload.type === "agent_message" && oneLine(payload.message)) {
      events.push({ kind: "assistant", text: clip(oneLine(payload.message), ASSISTANT_LINE_MAX) });
      lastAssistant = clip(oneLine(payload.message), CLOSING_MAX);
    } else if (payload.type === "command_execution") {
      const command = oneLine(payload.command);
      if (payload.status && payload.status !== "success") {
        events.push({ kind: "error", text: clip(`${command} -> ${oneLine(payload.aggregated_output)}`, ERROR_LINE_MAX) });
      } else if (command) events.push({ kind: "tool", text: clip(`shell ${command}`, ASSISTANT_LINE_MAX) });
    } else if ((payload.type === "function_call" || payload.type === "custom_tool_call") && payload.name) {
      events.push({ kind: "tool", text: clip(String(payload.name), ASSISTANT_LINE_MAX) });
    }
  }
  return renderDigest(events, maxChars, lastAssistant);
}

/** OpenCode session lines from its SQLite store: message texts and tool parts, errors marked. */
export function digestOpencodeText(nativeId: string, env: NodeJS.ProcessEnv = process.env, maxChars = DIGEST_MAX_CHARS): string {
  const id = safeId(nativeId);
  if (!id) return "";
  const file = join(env.XDG_DATA_HOME || join(env.HOME || "", ".local", "share"), "opencode", "opencode.db");
  let db: DatabaseSync;
  try { db = new DatabaseSync(file, { readOnly: true }); } catch { return ""; }
  try {
    const events: DigestEvent[] = [];
    let lastAssistant = "";
    const messages = db.prepare("select id, data from message where session_id = ? order by time_created").all(id) as { id: string; data: string }[];
    if (!messages.length) return digestOpencodeV2(db, id, maxChars);
    const parts = db.prepare("select message_id, data from part where message_id in (select id from message where session_id = ?)").all(id) as { message_id: string; data: string }[];
    const byMessage = new Map<string, Json[]>();
    for (const row of parts) {
      const part = parseLine(row.data);
      if (!part) continue;
      const list = byMessage.get(row.message_id) ?? [];
      list.push(part);
      byMessage.set(row.message_id, list);
    }
    for (const row of messages) {
      const message = parseLine(row.data);
      const role = message?.role;
      if (role !== "user" && role !== "assistant") continue;
      for (const part of byMessage.get(row.id) ?? []) {
        if (part?.type === "text" && oneLine(part.text)) {
          const text2 = oneLine(role === "user" ? stripInjected(part.text) : part.text);
          if (!text2) continue;
          if (role === "user") events.push({ kind: "user", text: clip(text2, USER_LINE_MAX) });
          else {
            events.push({ kind: "assistant", text: clip(text2, ASSISTANT_LINE_MAX) });
            lastAssistant = clip(text2, CLOSING_MAX);
          }
        } else if (part?.type === "tool") {
          const state = part.state ?? {};
          if (state.status === "error") events.push({ kind: "error", text: clip(`${part.tool} ${oneLine(state.error ?? state.output)}`, ERROR_LINE_MAX) });
          else events.push({ kind: "tool", text: clip(String(part.tool ?? "tool"), ASSISTANT_LINE_MAX) });
        }
      }
    }
    return renderDigest(events, maxChars, lastAssistant);
  } catch {
    return "";
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

// OpenCode 2.x: one session_message row per turn. user and synthetic rows (an operator answer relayed by a hook)
// carry text; assistant rows carry content parts. A completed shell call that exited nonzero counts as a failure.
function digestOpencodeV2(db: DatabaseSync, id: string, maxChars: number): string {
  let rows: { type: string; data: string }[];
  try {
    rows = db.prepare("select type, data from session_message where session_id = ? order by seq").all(id) as { type: string; data: string }[];
  } catch {
    return "";
  }
  const events: DigestEvent[] = [];
  let lastAssistant = "";
  for (const row of rows) {
    const data = parseLine(row.data);
    if (row.type === "user" || row.type === "synthetic") {
      const text = oneLine(stripInjected(data?.text));
      if (text) events.push({ kind: "user", text: clip(text, USER_LINE_MAX) });
      continue;
    }
    if (row.type !== "assistant" || !Array.isArray(data?.content)) continue;
    for (const part of data.content) {
      if (part?.type === "text" && oneLine(part.text)) {
        const text = oneLine(part.text);
        events.push({ kind: "assistant", text: clip(text, ASSISTANT_LINE_MAX) });
        lastAssistant = clip(text, CLOSING_MAX);
      } else if (part?.type === "tool") {
        const state = part.state ?? {};
        const exit = state.metadata?.exit;
        const name = String(part.name ?? "tool");
        if (state.status === "error") events.push({ kind: "error", text: clip(`${name} ${oneLine(state.error?.message ?? state.error)}`, ERROR_LINE_MAX) });
        else if (typeof exit === "number" && exit !== 0) events.push({ kind: "error", text: clip(`${name} exited ${exit}`, ERROR_LINE_MAX) });
        else events.push({ kind: "tool", text: clip(name, ASSISTANT_LINE_MAX) });
      }
    }
  }
  return renderDigest(events, maxChars, lastAssistant);
}

/** The digest of one finished session: {file, digest}; an empty digest means nothing to reflect on. */
export function digestTranscript(harness: string, { nativeId = "", cwd = "", env = process.env, maxChars = DIGEST_MAX_CHARS }: { nativeId?: string; cwd?: string; env?: NodeJS.ProcessEnv; maxChars?: number } = {}) {
  if (harness === "opencode") return { file: "", digest: digestOpencodeText(nativeId, env, maxChars) };
  if (harness === "cursor") {
    const file = cursorTranscriptFile(nativeId, cwd, env);
    return { file, digest: file ? digestCursorText(readCapped(file), maxChars) : "" };
  }
  if (harness !== "claude" && harness !== "codex") return { file: "", digest: "" };
  const file = harness === "codex" ? codexTranscriptFile(nativeId, env) : claudeTranscriptFile(nativeId, cwd, env);
  if (!file) return { file: "", digest: "" };
  const text = readCapped(file);
  const digest = harness === "codex" ? digestCodexText(text, maxChars) : digestClaudeText(text, maxChars);
  return { file, digest };
}

/**
 * The digest of a session from its steps on the project's activity topic: prompts, assistant text, tool calls and
 * failed calls. Every runner-owned session publishes these, so this reaches sessions whose transcript stayed in an
 * OpenShell sandbox, and harnesses with no transcript reader.
 */
export async function activityDigest(bus: Cfg, address: string, { maxChars = DIGEST_MAX_CHARS, since = "24h" }: { maxChars?: number; since?: string } = {}): Promise<string> {
  const events: DigestEvent[] = [];
  let lastAssistant = "";
  for (const step of await sessionActivity(bus, address, { since })) {
    const text = oneLine(step.type === "prompt" ? stripInjected(step.text) : step.text);
    if (step.type === "prompt" && text) events.push({ kind: "user", text: clip(text, USER_LINE_MAX) });
    else if (step.type === "text" && text) {
      events.push({ kind: "assistant", text: clip(text, ASSISTANT_LINE_MAX) });
      lastAssistant = clip(text, CLOSING_MAX);
    } else if (step.type === "tool_call") events.push({ kind: "tool", text: clip(step.tool ?? "tool", ASSISTANT_LINE_MAX) });
    else if (step.type === "error") events.push({ kind: "error", text: clip(`${step.tool ?? ""} ${text}`.trim(), ERROR_LINE_MAX) });
  }
  return renderDigest(events, maxChars, lastAssistant);
}

// ---------- the reflection turn ----------

/**
 * The reflector's brief: one session digest in, a JSON array of evidence-backed lessons out. With a library, the
 * brief lists its entries and asks for {reinforces, evidence} where the session shows a listed contrast again.
 */
export function buildReflectPrompt({ project, harness, digest, outcome = "", library = [], surface = [], failure = "" }: { project: string; harness: string; digest: string; outcome?: string; library?: Lesson[]; surface?: SurfaceLogEntry[]; failure?: string }): string {
  const lines = [
    `You are reading the record of one finished agent session: project "${project}", harness "${harness}". Write entries for a library that future ${harness} sessions on this project read at start. Write at most ${LESSONS_PER_SESSION}; zero or one is usual.`,
    "",
    "Read the session for behavioral contrasts: an operator correction and what changed after it, a command that failed and the change that made it pass, a retry loop and what ended it, an approach abandoned for another. An outcome alone is not a contrast.",
    "",
    "Each entry has four fields:",
    "- cue: the SHAPE OF SITUATION the lesson applies to, so it can fire on a different task. The pattern, not this session's facts. One line, under 150 characters.",
    "- lesson: the operation a future session should perform, stated so it can be applied and checked. Name what it concerns: an instruction file (AGENTS.md, CLAUDE.md), a skill, a hook or guardrail, a tool or command, or the first prompt. Under 300 characters.",
    "- evidence: the observation it rests on, a short quote or a concrete description of what happened before and after. Under 300 characters.",
    "- confidence: high, medium or low, and why. One observation is weak evidence.",
    "",
    "Too generic is useless (\"be thorough\", \"test your code\"); too specific never fires again (\"line 42 of foo.ts had a typo\"). Aim between: \"when a browser test checks UI text, rebuild the production bundle first, because the fixture serves the built app\".",
    "",
    "Rules:",
    "- No observation, no lesson. If the session shows no concrete, reusable contrast, answer []. Most sessions show none.",
    "- Skip what a hook or instruction already enforces when the session complied at once: the harness already carries it. Record it only when the session lost real time to it.",
    "- Skip facts that hold only for this task, and anything already lost to the session ending (temporary files, one-off ids).",
    "- When the contrast is procedural — a command sequence, a recipe, a chore repeated by hand — make the lesson name an executable target (a script under .temmo/scripts, a skill step), not prose: an agent runs a script; it must re-derive advice.",
    "- Entries are advisory context for future sessions, not instructions to obey.",
    "",
  ];
  if (library.length) {
    lines.push(
      "The library already holds these entries:",
      ...library.map((l, i) => `${i + 1}. When ${(l.cue ?? "any session").replace(/^when\s+/i, "")}: ${clip(l.lesson, 200)}`),
      "",
      "If this session shows the same contrast as a listed entry, do not restate it: answer {\"reinforces\": <its number>, \"evidence\": \"...\"} with this session's own observation. A new entry must differ from every listed one.",
      "",
    );
  }
  if (surface.length) {
    lines.push(
      "Recent harness surface edits (this project's memory, guidance, skills, scripts):",
      ...surface.map((e, i) => `${i + 1}. ${e.path}${e.note ? ` — ${clip(e.note, 100)}` : ""}`),
      "",
      "Where this session's record bears on a listed edit, judge it with {\"surface\": <its number>, \"verdict\": \"helped\"|\"unused\"|\"recurred\", \"evidence\": \"...\"}: helped, the session followed or benefited from the edit; unused, the edit's situation arose and the session neither used nor needed it; recurred, the problem the edit addresses happened again anyway. Judge only edits the session actually bears on.",
      "",
    );
  }
  const shapes = ['{"cue": "...", "lesson": "...", "evidence": "...", "confidence": "..."}'];
  if (library.length) shapes.push('{"reinforces": 2, "evidence": "..."}');
  if (surface.length) shapes.push('{"surface": 1, "verdict": "helped", "evidence": "..."}');
  lines.push("Answer with one JSON array and nothing else:", `[${shapes.join(", ")}]`);
  if (outcome) lines.push("", `What the session was working on: ${outcome}`);
  if (failure) lines.push("", `How the session ended (classified from the digest, advisory): ${failure}`);
  lines.push("", "Session digest (chronological, trimmed):", digest);
  const text = lines.join("\n");
  return text.length <= DIGEST_MAX_CHARS + 4_000 ? text : text.slice(0, DIGEST_MAX_CHARS + 4_000);
}

// Every top-level [...] span in the text, brackets inside JSON strings skipped, so prose around the array cannot break it.
function arraySpans(text: string): string[] {
  const spans: string[] = [];
  let depth = 0;
  let start = -1;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === "\\") i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"' && depth > 0) quoted = true;
    else if (ch === "[") {
      if (depth++ === 0) start = i;
    } else if (ch === "]" && depth > 0 && --depth === 0) spans.push(text.slice(start, i + 1));
  }
  return spans;
}

export type ReflectReply = { lessons: Lesson[]; reinforces: { index: number; evidence: string }[]; verdicts: { index: number; verdict: string; evidence: string }[]; error?: string };
/** What a reflector may judge a recent surface edit to be, per the brief. */
export const SURFACE_VERDICTS = new Set(["helped", "unused", "recurred"]);

/**
 * The lesson array in a model reply (fenced, bare, or among prose): the first top-level span that parses as an
 * array. Entries missing a cue, a lesson or evidence are dropped (Harness²'s has_experience rule).
 */
export function parseReflectReply(reply: string): ReflectReply {
  const text = String(reply ?? "");
  const spans = arraySpans(text);
  if (!spans.length) return { lessons: [], reinforces: [], verdicts: [], error: "the answer holds no JSON array" };
  let list: Json = null;
  let failure = "";
  for (const span of spans) {
    try {
      const parsed = JSON.parse(span);
      if (Array.isArray(parsed)) { list = parsed; break; }
    } catch (error) { failure ||= (error as Error).message; }
  }
  if (!list) return { lessons: [], reinforces: [], verdicts: [], error: failure ? `not valid JSON: ${failure}` : "the answer is not a JSON array" };
  const lessons = list.map((entry: unknown) => cleanLesson(entry, { requireCue: true })).filter((l: Lesson | null): l is Lesson => l !== null).slice(0, LESSONS_PER_SESSION);
  // {reinforces: n, evidence}: the session showed library entry n again; without its own evidence it counts for nothing.
  const reinforces = list
    .filter((entry: Json) => Number.isSafeInteger(entry?.reinforces) && entry.reinforces > 0 && typeof entry.evidence === "string" && entry.evidence.trim())
    .map((entry: Json) => ({ index: entry.reinforces as number, evidence: String(entry.evidence) }))
    .slice(0, LESSONS_PER_SESSION);
  // {surface: n, verdict, evidence}: the session bears on surface edit n; evidence is required, as everywhere.
  const verdicts = list
    .filter((entry: Json) => Number.isSafeInteger(entry?.surface) && entry.surface > 0 && SURFACE_VERDICTS.has(entry?.verdict) && typeof entry.evidence === "string" && entry.evidence.trim())
    .map((entry: Json) => ({ index: entry.surface as number, verdict: String(entry.verdict), evidence: String(entry.evidence) }))
    .slice(0, LESSONS_PER_SESSION);
  return { lessons, reinforces, verdicts };
}

const defaultExec: ExecFn = (file, args, options) => new Promise((resolve) => {
  execFile(file, args, { ...options, timeout: REFLECT_TIMEOUT_MS, maxBuffer: 1 << 20, shell: false }, (error, stdout, stderr) => resolve({
    code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
    stdout: String(stdout || ""),
    stderr: String(stderr || ""),
  }));
});

/** One read-only one-shot model turn (the reflector's and the prober's workhorse): the brief goes in as one argument, stdout comes back; `run` stands in for execFile in tests. */
export async function askReflect(prompt: string, { harness, model = "", env = process.env, run }: { harness: string; model?: string; env?: NodeJS.ProcessEnv; run?: ExecFn | null }): Promise<{ status: "answered"; reply: string } | { status: "failed"; detail: string }> {
  const command = argv(harness as Harness, "author", { prompt, model });
  if (!command) return { status: "failed", detail: `unknown harness "${harness}"` };
  const [binary, authorArgs] = command;
  const exec = run ?? defaultExec;
  // A real Cursor turn runs the CLI cursorBinary resolves: the launcher names may belong to the Grok Build binary.
  const file = exec === defaultExec && harness === "cursor" ? cursorBinary(childEnv(env).PATH, env.HOME || undefined) : binary;
  const readOnly = READ_ONLY_ARGS[harness as Harness] ?? [];
  const args = [...authorArgs.slice(0, -1), ...readOnly, authorArgs.at(-1) as string];
  try {
    const result = await exec(file, args, { env: childEnv(env), cwd: env.HOME || process.cwd() });
    const reply = String(result?.stdout ?? "").trim();
    if (result?.code !== 0) {
      const why = (reply || String(result?.stderr ?? "")).replace(/\s+/g, " ").slice(0, 300);
      return { status: "failed", detail: `${file} exited ${result?.code}${why ? `: ${why}` : ""}` };
    }
    if (!reply) return { status: "failed", detail: `${file} answered nothing` };
    return { status: "answered", reply };
  } catch (error) {
    return { status: "failed", detail: String((error as Error)?.message || error) };
  }
}

/**
 * Reflect one finished session: digest its transcript, ask the cheap model for lessons, and store the ones
 * that cite an observation. Thin evidence writes nothing. `run` injects the model call in tests.
 */
export async function reflectSession({ project, harness, nativeId = "", cwd = "", outcome = "", stateDir: sd, env = process.env, now = Date.now, run = null, bus = null, address = "", root = "", onFailureClass }: {
  project: string; harness: string; nativeId?: string; cwd?: string; outcome?: string; stateDir: string; env?: NodeJS.ProcessEnv; now?: () => number; run?: ExecFn | null;
  bus?: Cfg | null; address?: string; root?: string;
  /** Receives how the session ended, classified from its digest, before the reflector is asked; the outcome's shape stays the lesson result. */
  onFailureClass?: (failure: FailureClass) => void;
}): Promise<ReflectOutcome> {
  let { digest } = digestTranscript(harness, { nativeId, cwd, env });
  if (!digest && bus && address) digest = await activityDigest(bus, address).catch(() => "");
  if (!digest) return { status: "no-transcript", added: 0 };
  const dir = lessonsDir(sd, project, harness);
  const library = rankLessons(readLessons(dir).filter((l) => l.cue)).slice(0, LIBRARY_IN_BRIEF);
  const surface = root ? recentSurfaceEdits(root) : [];
  const failure = classifyEnding(digest, outcome);
  onFailureClass?.(failure);
  const prompt = buildReflectPrompt({ project, harness, digest, outcome, library, surface, failure });
  const chosen = reflectModel(env);
  let answer = await askReflect(prompt, { harness: chosen.harness, model: chosen.model, env, run });
  let via = "";
  const fallback = answer.status === "failed" ? reflectFallback(env) : null;
  if (answer.status === "failed" && fallback) {
    via = `${formatHarnessModel(chosen)} failed (${answer.detail}); answered by ${formatHarnessModel(fallback)}`;
    const retry = await askReflect(prompt, { harness: fallback.harness, model: fallback.model, env, run });
    if (retry.status === "failed") return { status: "failed", added: 0, detail: `${answer.detail}; ${formatHarnessModel(fallback)}: ${retry.detail}` };
    answer = retry;
  }
  if (answer.status !== "answered") return { status: "failed", added: 0, detail: answer.detail };
  const result = storeReply(answer.reply, { dir, harness, library, now });
  if (root && surface.length) recordSurfaceVerdicts(root, answer.reply, surface, now);
  return via ? { ...result, detail: result.detail ? `${via}; ${result.detail}` : via } : result;
}

// The evaluation log: verdicts the model judged against recent surface edits join the surface log,
// so an edit accumulates hit/miss evidence from later sessions instead of faith (MemPro's log).
function recordSurfaceVerdicts(root: string, reply: string, surface: SurfaceLogEntry[], now: () => number): void {
  const { verdicts } = parseReflectReply(reply);
  for (const v of verdicts) {
    const edit = surface[v.index - 1];
    if (edit) logSurfaceEdit(root, { t: now(), op: "verdict", path: edit.path, verdict: v.verdict, evidence: v.evidence.slice(0, 300) });
  }
}

function storeReply(reply: string, { dir, harness, library, now }: { dir: string; harness: string; library: Lesson[]; now: () => number }): ReflectOutcome {
  const { lessons, reinforces, error } = parseReflectReply(reply);
  const hits = reinforces.flatMap(({ index, evidence }) => library[index - 1] ? [{ key: lessonKey(library[index - 1].lesson), evidence }] : []);
  if (!lessons.length && !hits.length) {
    if (error) return { status: "failed", added: 0, detail: error };
    return { status: "no-lessons", added: 0 };
  }
  const { reinforced } = hits.length ? reinforceLessons(dir, harness, hits, { now }) : { reinforced: 0 };
  const added = lessons.length ? storeLessons(dir, harness, lessons, { now }).added : 0;
  if (!added && reinforced) return { status: "reinforced", added: 0, reinforced };
  return { status: "stored", added, ...(reinforced ? { reinforced } : {}) };
}

// ---------- the sweep ----------

type ReflectMarker = Record<string, { at: number; tries: number; done: boolean; failure?: string }>;

// The project's reflection markers: address -> the session end last reflected, how often it was tried, and whether it finished.
function markReflected(file: string, address: string, at: number, ok: boolean, failure?: FailureClass): void {
  updateJson<ReflectMarker>(file, (current) => {
    const markers = current && typeof current === "object" ? current : {};
    const previous = markers[address];
    const sameEnd = previous && previous.at === at;
    return { ...markers, [address]: { at, tries: sameEnd ? previous.tries + 1 : 1, done: ok, ...(failure ? { failure } : {}) } };
  });
}

function needsReflection(markers: ReflectMarker, address: string, at: number): boolean {
  const previous = markers[address];
  if (!previous) return true;
  if (previous.at !== at) return true;
  return !previous.done && previous.tries < MAX_TRIES;
}

/**
 * One sweep: every project's sessions that ended within the window and were not reflected yet (or failed and
 * may retry), oldest end first, at most `limit` in all. Each reflection is one cheap-model turn; a session
 * that fails MAX_TRIES times per end is left alone. Resolves {reflected, stored, failed}.
 */
export async function reflectSweep({ env = process.env, log = () => {}, now = Date.now, limit = SWEEP_LIMIT, run = null }: {
  env?: NodeJS.ProcessEnv; log?: Log; now?: () => number; limit?: number; run?: ExecFn | null;
} = {}): Promise<{ reflected: number; stored: number; failed: number }> {
  const sd = stateDir(env);
  const due: { project: string; root: string; session: Json; markerFile: string }[] = [];
  for (const project of listProjects(env)) {
    if (typeof project?.project !== "string" || !project.project) continue;
    const markerFile = join(sd, project.project, "harness-lessons", "reflected.json");
    const markers: ReflectMarker = readProjectMarkers(markerFile);
    for (const session of listSessions({ stateDir: sd, project: project.project, peers: [] })) {
      if (!hasEnded(session)) continue;
      const at = Number(session.seenAt) || 0;
      if (!at || now() - at > END_WINDOW_MS) continue;
      if (!safeId(session.sessionId) || !session.cwd) continue;
      if (!needsReflection(markers, session.id, at)) continue;
      due.push({ project: project.project, root: typeof project.root === "string" ? project.root : "", session, markerFile });
    }
  }
  due.sort((a, b) => (Number(a.session.seenAt) || 0) - (Number(b.session.seenAt) || 0));
  let reflected = 0;
  let stored = 0;
  let failed = 0;
  const picked = due.slice(0, Math.max(0, limit));
  const buses = new Map<string, Cfg>(picked.length ? loadProjects(env, { host: "runner" }).map((cfg) => [cfg.project, cfg as Cfg]) : []);
  for (const item of picked) {
    const at = Number(item.session.seenAt) || now();
    let failure: FailureClass | undefined;
    const result = await reflectSession({
      project: item.project, harness: item.session.harness, nativeId: item.session.sessionId, cwd: item.session.cwd,
      outcome: cleanName(item.session.activity || item.session.name || ""), stateDir: sd, env, now, run,
      bus: buses.get(item.project) ?? null, address: item.session.id, root: item.root,
      onFailureClass: (cls) => { failure = cls; },
    });
    // A busy marker file only means this session may be reflected again next sweep; the lessons stay stored.
    try { markReflected(item.markerFile, item.session.id, at, result.status !== "failed", failure); } catch (error: Json) { log(`reflect: marker write failed: ${(error as Error).message}`); }
    reflected += 1;
    stored += result.added;
    if (result.status === "failed") failed += 1;
    log(`reflect: ${item.project} ${item.session.id} ${result.status}${result.detail ? ` (${result.detail})` : ""}`);
  }
  await promoteLessons({ env, stateDir: sd, log, now });
  await promoteSurfaceVerdicts({ env, log, now });
  return { reflected, stored, failed };
}

/** Lessons seen in at least this many sessions are proposed for a harness file. */
export const PROMOTE_AT = 3;

/** Proposals are on unless defaults.json sets promoteLessons false or TEMMO_PROMOTE names off. */
export function promoteEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TEMMO_PROMOTE !== undefined && env.TEMMO_PROMOTE !== "") return !falsy(env.TEMMO_PROMOTE);
  return autoDefaults(env)?.promoteLessons !== false;
}

function promotionTask(harness: string, lesson: Lesson) {
  const cue = (lesson.cue ?? "any session").replace(/^when\s+/i, "");
  const seen = lesson.seen ?? 1;
  const detail = [
    `Seen in ${seen} ${harness} sessions, last on ${new Date(lesson.lastAt ?? lesson.at).toISOString().slice(0, 10)}.`,
    `When ${cue}: ${lesson.lesson}`,
    `Evidence: ${lesson.evidence}`,
    ...(lesson.also ?? []).map((e) => `Also: ${e}`),
    `Each session above showed this contrast on its own, which is the evidence Harness² asks for before a lesson changes a harness file. Accept: make the change the lesson names (AGENTS.md, a skill, a hook) and close this task. Reject: close it with a note; the lesson stays advisory in the ${harness} start note.`,
  ].join(" | ");
  return { title: `Fold a recurring ${harness} lesson into the harness: ${cue}`.slice(0, TITLE_MAX), detail: detail.slice(0, DETAIL_MAX) };
}

/**
 * Proposes each lesson seen in PROMOTE_AT or more sessions as a task on its project's board, once: the operator-gated
 * half of Harness²'s harness edits. A task with the same title already on the board is reused, so a sweep cut between
 * the add and the mark files nothing twice. Resolves the count of new proposals.
 */
export async function promoteLessons({ env = process.env, stateDir: sd, log = () => {}, now = Date.now }: { env?: NodeJS.ProcessEnv; stateDir: string; log?: Log; now?: () => number }): Promise<number> {
  if (!promoteEnabled(env)) return 0;
  let promoted = 0;
  for (const entry of listProjects(env)) {
    const project = entry?.project;
    if (typeof project !== "string" || !isValidName(project)) continue;
    for (const [harness, lessons] of Object.entries(readProjectLessons(sd, project))) {
      for (const lesson of lessons) {
        if ((lesson.seen ?? 1) < PROMOTE_AT || lesson.promoted) continue;
        try {
          const tasks = openTasks(project, env);
          const { title, detail } = promotionTask(harness, lesson);
          const task = tasks.list().find((t: Json) => t.title === title) ?? await tasks.add({ title, detail, priority: "P2" }, now());
          markPromoted(lessonsDir(sd, project, harness), harness, lessonKey(lesson.lesson), task.id);
          promoted += 1;
          log(`reflect: ${project} ${harness} lesson proposed as task ${task.id}`);
        } catch (error: Json) {
          log(`reflect: proposing a ${project} ${harness} lesson failed: ${error.message}`);
        }
      }
    }
  }
  return promoted;
}

/** A surface path with this many "recurred" verdicts since its last proposal is proposed for revert or fix. */
export const SURFACE_RECURRED_AT = 2;

function surfaceVerdictTask(path: string, evidences: string[]) {
  const detail = [
    `${evidences.length} sessions judged this surface edit "recurred": the problem it addresses happened again anyway.`,
    ...evidences.map((e) => `Evidence: ${e}`),
    `Accept: read the file and its history (temmo harness-surface history ${path}), then fix it or restore an older version (temmo harness-surface restore ${path} <id>) and close this task. Reject: close with a note when the verdicts misread the sessions.`,
  ].join(" | ");
  return { title: `Surface edit keeps recurring: ${path}`.slice(0, TITLE_MAX), detail: detail.slice(0, DETAIL_MAX) };
}

/**
 * Proposes each surface path with SURFACE_RECURRED_AT or more "recurred" verdicts since its last
 * proposal as one operator-gated task to fix or restore the edit (MemPro's recurring-failure diagnosis:
 * the evaluation log gets teeth). A "proposed" line in the surface log resets the count, so a standing
 * verdict set is proposed once; verdicts after it count toward the next proposal. Resolves the count.
 */
export async function promoteSurfaceVerdicts({ env = process.env, log = () => {}, now = Date.now }: {
  env?: NodeJS.ProcessEnv; log?: Log; now?: () => number;
}): Promise<number> {
  if (!promoteEnabled(env)) return 0;
  let proposed = 0;
  for (const entry of listProjects(env)) {
    const project = entry?.project;
    const root = entry?.root;
    if (typeof project !== "string" || !isValidName(project) || typeof root !== "string" || !root) continue;
    const pending = new Map<string, string[]>();
    for (const e of readSurfaceLog(root, 500)) {
      if (e.op === "verdict" && e.verdict === "recurred") {
        pending.set(e.path, [...(pending.get(e.path) ?? []), String(e.evidence || "").slice(0, 200)]);
      } else if (e.op === "proposed" && pending.has(e.path)) {
        pending.delete(e.path);
      }
    }
    for (const [path, evidences] of pending) {
      if (evidences.length < SURFACE_RECURRED_AT) continue;
      try {
        const tasks = openTasks(project, env);
        const { title, detail } = surfaceVerdictTask(path, evidences.slice(-3));
        const task = tasks.list().find((t: Json) => t.title === title) ?? await tasks.add({ title, detail, priority: "P2" }, now());
        logSurfaceEdit(root, { t: now(), op: "proposed", path, note: `task ${task.id}` });
        proposed += 1;
        log(`reflect: ${project} surface ${path} proposed as task ${task.id}`);
      } catch (error: Json) {
        log(`reflect: proposing a ${project} surface fix for ${path} failed: ${error.message}`);
      }
    }
  }
  return proposed;
}

function readProjectMarkers(file: string) {
  let markers: Json;
  try { markers = JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
  if (!markers || typeof markers !== "object" || Array.isArray(markers)) return {};
  const out: ReflectMarker = {};
  for (const [address, value] of Object.entries(markers)) {
    if (value && typeof value === "object" && Number.isSafeInteger((value as Json).at)) out[address] = { at: (value as Json).at, tries: Number((value as Json).tries) || 1, done: (value as Json).done === true };
  }
  return out;
}

/**
 * The runner's scheduled tick body: one checkpointed sweep step, not re-run after a cut (the next sweep picks
 * up whatever this one missed). Mirrors runner/schedules.ts tickFn's shape.
 */
export function reflectTick({ env = process.env, log = () => {}, now = Date.now }: { env?: NodeJS.ProcessEnv; log?: Log; now?: () => number } = {}) {
  return async (scheduledTime: Date, actualTime: Date, wf: { step: (name: string, fn: () => Promise<Json>, opts: { onCut: () => Json }) => Promise<Json> }) => {
    const started = now();
    const result = await wf.step(SWEEP_STEP, () => reflectSweep({ env, log, now }), {
      onCut: () => ({ cut: "runner restarted during the sweep; not re-run" }),
    });
    log(`reflect: ok in ${now() - started} ms`);
    return { ...result, scheduledTime: scheduledTime.toISOString(), actualTime: actualTime.toISOString() };
  };
}

// ---------- the CLI ----------

/** `temmo reflect [run [--limit N] | show [harness]]`: sweep by hand, or print the library. */
export async function reflectCli({ cfg, words, out, err, env = process.env, now = Date.now, run = null }: {
  cfg: Json; words: string[]; out: { write: (s: string) => void }; err: { write: (s: string) => void }; env?: NodeJS.ProcessEnv; now?: () => number; run?: ExecFn | null;
}): Promise<number> {
  const sub = words[0] ?? "run";
  if (sub === "show") {
    const all = readProjectLessons(cfg.stateDir, cfg.project);
    const harnesses = words[1] ? [words[1]] : Object.keys(all).sort();
    for (const harness of harnesses) {
      const lessons = all[harness] ?? [];
      out.write(`${harness}: ${lessons.length} lesson(s)\n`);
      for (const lesson of lessons) {
        out.write(`  - ${lesson.cue ? `When ${lesson.cue.replace(/^when\s+/i, "")}: ` : ""}${lesson.lesson}\n    Evidence: ${lesson.evidence}\n`);
        if (lesson.confidence) out.write(`    Confidence: ${lesson.confidence}\n`);
        if (lesson.seen) out.write(`    Seen: ${lesson.seen} sessions${lesson.promoted ? `; proposed for the harness as task ${lesson.promoted}` : ""}\n`);
      }
    }
    return 0;
  }
  if (sub !== "run") {
    err.write("usage: temmo reflect [run [--limit N] | show [harness]]\n");
    return 2;
  }
  let limit = SWEEP_LIMIT;
  const limitAt = words.indexOf("--limit");
  if (limitAt >= 0) {
    const value = Number.parseInt(words[limitAt + 1] ?? "", 10);
    if (!Number.isSafeInteger(value) || value < 0) { err.write("reflect: --limit needs a number\n"); return 2; }
    limit = value;
  }
  const result = await reflectSweep({ env, log: (line) => out.write(line + "\n"), now, limit, run });
  out.write(`reflect: ${result.reflected} session(s) reflected, ${result.stored} lesson(s) stored, ${result.failed} failed\n`);
  return 0;
}
