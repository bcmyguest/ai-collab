/**
 * Derives the pad's runner-owned changes and verification lines from adapter tool-call events
 * (docs/roadmap.md stage 3, piece 3, decision 3). The runner buffers one tracker per session and flushes it at turn end.
 */
import { stripControl } from "./format.ts";
import { ourMetadata } from "./names.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- adapter events are untrusted JSON, read field by field
type Json = any;

// The AG-UI tool-call event types, as the adapters emit them (lib/agui.ts).
const TOOL_CALL_CHUNK = "TOOL_CALL_CHUNK";
const TOOL_CALL_RESULT = "TOOL_CALL_RESULT";
// Tools that write files: Claude Edit/Write/MultiEdit, Codex Edit and apply_patch, OpenCode edit/write.
const FILE_TOOL = /^(edit|write|multiedit|notebookedit|patch|apply_patch)$/i;
const WRITE_TOOL = /^write$/i;
// Tools that run a shell command: Claude and Codex Bash, OpenCode bash and shell, Codex exec, Cursor execute.
const SHELL_TOOL = /^(bash|shell|exec|execute|terminal|command)$/i;
// Test, lint and typecheck commands worth a verification line.
const VERIFY_COMMAND = /(?:\bnode\s+--test\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint\b|\b(?:npm|pnpm|yarn|bun)\s+run\s+typecheck\b|\btsc\b|\bpytest\b|\bvitest\b|\bjest\b|\bgo\s+test\b)/;
// A shell command that commits; the subject rides -m or --message when the command shows one.
const COMMIT_COMMAND = /\bgit\s+commit\b/;
const COMMIT_SUBJECT = /(?:-m|--message)[=\s]+["']?([^"'\n]+)/;
// The files an apply_patch envelope names per section.
const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
// Longest command or subject kept in one line, so a giant one-off script cannot crowd the section out.
const LINE_MAX = 160;

/** One session's buffered activity: change lines newest-last, the latest verification line per command, and calls awaiting their result. */
export type PadActivity = { changes: string[]; verify: Map<string, string>; running: Map<string, Json> };

export function createPadActivity(): PadActivity {
  return { changes: [], verify: new Map(), running: new Map() };
}

/** Buffers what one tool-call event says the session did; a result confirms the call actually ran. */
export function trackEvent(a: PadActivity, e: Json): void {
  if (e?.type === TOOL_CALL_CHUNK) trackCall(a, e);
  else if (e?.type === TOOL_CALL_RESULT) trackResult(a, e);
}

/** One turn's lines for the runner-owned pad sections. */
export type PadLines = { changes: string[]; verification: string[] };

/** Drains the buffers: the change lines and the latest verification line per command, newest last. */
export function takeLines(a: PadActivity): PadLines {
  const changes = a.changes.splice(0);
  const verification = [...a.verify.values()];
  a.verify.clear();
  a.running.clear();
  return { changes, verification };
}

function trackCall(a: PadActivity, e: Json): void {
  const id = e.toolCallId;
  if (typeof id !== "string" || !id) return;
  const name = String(e.toolCallName || "");
  if (FILE_TOOL.test(name)) {
    const paths = filePaths(name, e.delta);
    if (paths.length) a.running.set(id, { kind: "file", verb: WRITE_TOOL.test(name) ? "Wrote" : "Edited", paths });
    return;
  }
  if (SHELL_TOOL.test(name)) {
    const command = commandOf(e.delta);
    if (!command) return;
    if (COMMIT_COMMAND.test(command)) a.running.set(id, { kind: "commit", command });
    else if (VERIFY_COMMAND.test(command)) a.running.set(id, { kind: "verify", command });
  }
}

function trackResult(a: PadActivity, e: Json): void {
  const id = e.toolCallId;
  const entry = typeof id === "string" ? a.running.get(id) : undefined;
  if (!entry) return;
  a.running.delete(id);
  const failed = ourMetadata(e.metadata)?.failed === true;
  if (entry.kind === "file" && !failed) for (const path of entry.paths) addChange(a, `${entry.verb} ${path}`);
  else if (entry.kind === "commit" && !failed) addChange(a, commitLine(entry.command));
  else if (entry.kind === "verify") a.verify.set(entry.command, `${oneLine(entry.command)}: ${outcomeOf(String(e.content ?? ""), failed)}`);
}

// One line per change; a repeat moves to the end, where the cap keeps it.
function addChange(a: PadActivity, line: string): void {
  const at = a.changes.indexOf(line);
  if (at >= 0) a.changes.splice(at, 1);
  a.changes.push(line);
}

// The files an edit-family call names: a path field, Codex's changes array, or apply_patch sections.
function filePaths(tool: string, delta: unknown): string[] {
  const text = typeof delta === "string" ? delta : "";
  const value = jsonOf(text);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const one = value.file_path ?? value.filePath ?? value.path;
    if (typeof one === "string" && one.trim()) return [oneLine(one)];
    if (Array.isArray(value.changes)) return value.changes.map((c: Json) => (typeof c?.path === "string" ? oneLine(c.path) : "")).filter(Boolean);
    const patch = [value.command, value.input, value.patch].find((p: Json) => typeof p === "string" && p.includes("*** "));
    return patch ? patchPaths(patch) : [];
  }
  return /^apply_patch$/i.test(tool) ? patchPaths(text) : [];
}

const patchPaths = (text: string) => [...text.matchAll(PATCH_FILE)].map((m) => oneLine(m[1])).filter(Boolean);

// The command a shell call runs: its command field, or for a Codex exec script the quoted command that carries the signal.
function commandOf(delta: unknown): string {
  const text = typeof delta === "string" ? delta : "";
  const value = jsonOf(text);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const command = value.command ?? value.cmd;
    if (typeof command === "string") return oneLine(command);
  }
  const quoted = [...text.matchAll(/["'`]([^"'`\n]+)["'`]/g)].map((m) => m[1]);
  return oneLine(quoted.find((q) => VERIFY_COMMAND.test(q) || COMMIT_COMMAND.test(q)) ?? text);
}

// A commit line: the -m subject when the command shows one.
function commitLine(command: string): string {
  const subject = COMMIT_SUBJECT.exec(command)?.[1]?.trim();
  return subject ? `Committed: ${subject}` : "Committed";
}

// The outcome a tool result shows: pass and fail counts, else an exit code, else the failed flag.
function outcomeOf(content: string, failed: boolean): string {
  const count = (word: string) => {
    const m = new RegExp(`(\\d+)\\s+${word}(?:ed)?\\b|\\b${word}(?:ed)?[:\\s]+(\\d+)`, "i").exec(content);
    return m ? Number(m[1] ?? m[2]) : undefined;
  };
  const parts = [count("pass"), count("fail")].map((n, i) => (n === undefined ? "" : `${n} ${i ? "failed" : "passed"}`)).filter(Boolean);
  if (parts.length) return parts.join(", ");
  const exit = /exit code (\d+)/i.exec(content)?.[1];
  if (exit !== undefined) return exit === "0" ? "passed" : `exit ${exit}`;
  return failed ? "failed" : "passed";
}

// One clean line: control characters gone, whitespace collapsed, cut to LINE_MAX.
function oneLine(text: string): string {
  const flat = stripControl(text).replace(/\s+/g, " ").trim();
  return flat.length > LINE_MAX ? `${flat.slice(0, LINE_MAX - 1)}…` : flat;
}

const jsonOf = (text: string): Json => {
  try { return JSON.parse(text); } catch { return null; }
};
