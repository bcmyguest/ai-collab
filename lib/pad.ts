/**
 * Session pad: one file per session, the recap that keeps a long session on course
 * across compaction, wake and restart (docs/roadmap.md stage 3; arXiv 2611.05306).
 * The agent writes objective, facts, dead ends and plan; changes and verification are runner-owned
 * (piece 3 writes them from activity rows), so updatePad refuses them. Both writers add to constraints (piece 4):
 * the runner copies (brief) and (operator) rule lines, the agent adds (agent) lines, and no writer replaces the others.
 */
import { join } from "node:path";
import { stripControl } from "./format.ts";
import { readJson, writeJson } from "./store.ts";

// One section's character cap; the capped sections stay small enough to inject at every wake, restart and compaction.
export const PAD_SECTION_MAX = 2000;
// The paper's six parts plus the constraint line, in injection order; constraints lead so a compacted session meets its rules first.
export const PAD_SECTIONS = ["constraints", "objective", "facts", "changes", "verification", "dead_ends", "plan"] as const;
// The four the agent writes; changes and verification belong to the runner (decision 3).
export const PAD_AGENT_SECTIONS = ["objective", "facts", "dead_ends", "plan"] as const;
export const PAD_RUNNER_SECTIONS = ["changes", "verification"] as const;
// The section both writers add to (piece 4); each line carries its source: (brief), (operator) or (agent).
export const PAD_CONSTRAINTS = "constraints";
const ADDRESS = /^[a-z0-9-]+#[a-f0-9]{16}$/;
// The command a verification line records: everything before the outcome, so a re-run replaces its line.
const VERIFY_KEY = ": ";
const HEADINGS: Record<(typeof PAD_SECTIONS)[number], string> = {
  constraints: "Constraints", objective: "Objective", facts: "Facts and decisions", changes: "Changes", verification: "Verification", dead_ends: "Dead ends", plan: "Remaining plan",
};
// A line is rule-like when it carries one of these words (piece 4); the runner copies such lines from the brief and operator messages.
const RULE_LINE = /\b(?:never|always|don['\u2019]t|do not|must not|only)\b/i;
// The source tag a stored constraint line starts with.
const CONSTRAINT_SOURCE = /^\((brief|operator|agent)\)\s+/;
// Longest constraint line kept, tag included; a longer one is cut with an ellipsis.
const CONSTRAINT_LINE_MAX = 200;

export type PadConfig = { stateDir: string; project: string; peer: string; session?: string };
export type Pad = { v: 1; address: string; updatedAt: number; [section: string]: unknown };

/** The pad file of one session address, beside the registry in the state dir (decision 6). */
export function padFile(cfg: PadConfig, address: string): string {
  if (!ADDRESS.test(address || "")) throw new Error("invalid session address");
  return join(cfg.stateDir, cfg.project, "pads", `${address}.json`);
}

/** The pad of one session address, or null when it is absent, corrupt, or the address is malformed. */
export function readPad(cfg: PadConfig, address: string): Pad | null {
  if (!ADDRESS.test(address || "")) return null;
  const pad = readJson<Pad>(padFile(cfg, address));
  return pad && pad.v === 1 && pad.address === address ? pad : null;
}

/**
 * Merge agent-written sections into the session's pad and write it atomically.
 * Refuses another session's label, a runner-owned section, and a section over PAD_SECTION_MAX.
 * constraints is merged, not replaced: the agent adds (agent) lines and cannot remove the runner's lines.
 */
export function updatePad(cfg: PadConfig, { label, sections }: { label: string; sections: Record<string, unknown> }): Pad {
  if (!cfg.session || label !== cfg.session) throw new Error("A session can only write its own pad");
  const address = `${cfg.peer}#${label}`;
  if (!ADDRESS.test(address)) throw new Error("invalid session address");
  for (const key of Object.keys(sections)) {
    if ((PAD_RUNNER_SECTIONS as readonly string[]).includes(key)) throw new Error(`${key} is written by the runner; the pad tool refuses it`);
    if (!(PAD_AGENT_SECTIONS as readonly string[]).includes(key) && key !== PAD_CONSTRAINTS) throw new Error(`${key} is not a pad section you can write`);
    if (typeof sections[key] !== "string") throw new Error(`${key} must be a string`);
  }
  const pad: Pad = readPad(cfg, address) ?? { v: 1, address, updatedAt: 0 };
  for (const key of Object.keys(sections)) {
    const text = stripControl(sections[key]).trim();
    if (text.length > PAD_SECTION_MAX) throw new Error(`${key} is ${text.length} characters; the cap is ${PAD_SECTION_MAX}`);
    // The agent's constraint lines join the section as (agent) lines; a forged source tag is stripped before tagging.
    pad[key] = key === PAD_CONSTRAINTS
      ? capConstraints(dedupeLast([...sectionLines(pad[key]), ...agentConstraintLines(text)]))
      : text;
  }
  pad.updatedAt = Date.now();
  writeJson(padFile(cfg, address), pad);
  return pad;
}

// The lines of a pad section; a non-string reads as none.
const sectionLines = (value: unknown): string[] => (typeof value === "string" && value !== "" ? value.split("\n") : []);
// One pad line per entry: control characters and embedded newlines are gone before the line joins the section.
const cleanRunnerLine = (line: string): string => stripControl(line).replace(/\s*\n\s*/g, " ").trim();
// Drops earlier copies so a repeated line sits at the end, where the cap keeps it.
const dedupeLast = (lines: string[]): string[] => lines.filter((line, at) => lines.lastIndexOf(line) === at);
// The command a verification line carries: its part before the outcome separator.
const verifyKey = (line: string): string => line.split(VERIFY_KEY)[0];

// Joins section lines under the cap; over it the oldest lines go first, so the newest survive.
function capLines(lines: string[]): string {
  const kept = lines.filter((line) => line !== "");
  while (kept.length > 1 && kept.join("\n").length > PAD_SECTION_MAX) kept.shift();
  const text = kept.join("\n");
  return text.length > PAD_SECTION_MAX ? text.slice(0, PAD_SECTION_MAX) : text;
}

/**
 * Merges runner-derived lines into the session's changes and verification sections and writes the pad atomically
 * (decision 3, piece 3). This is the runner's writer: it bypasses the agent refusal, dedupes lines, replaces the
 * verification line of a repeated command, and keeps the newest lines when a section passes PAD_SECTION_MAX.
 * A head with its stampedAt is stored beside the lines (piece 6): the worktree commit the pad was written at,
 * so an injection can tell whether the pad went stale since. A write with only a stamp still writes.
 */
export function recordRunnerSections(
  cfg: PadConfig, address: string,
  { changes = [], verification = [], head = "", stampedAt = 0 }: { changes?: string[]; verification?: string[]; head?: string; stampedAt?: number },
): Pad | null {
  if (!ADDRESS.test(address || "")) throw new Error("invalid session address");
  const pad = readPad(cfg, address);
  if (!changes.length && !verification.length && !head) return pad;
  const next: Pad = pad ?? { v: 1, address, updatedAt: 0 };
  if (changes.length) next.changes = capLines(dedupeLast([...sectionLines(next.changes), ...changes.map(cleanRunnerLine)]));
  if (verification.length) {
    const fresh = verification.map(cleanRunnerLine);
    const keys = new Set(fresh.map(verifyKey));
    next.verification = capLines(dedupeLast([...sectionLines(next.verification).filter((line) => !keys.has(verifyKey(line))), ...fresh]));
  }
  if (head) { next.head = head; next.stampedAt = stampedAt; }
  next.updatedAt = Date.now();
  writeJson(padFile(cfg, address), next);
  return next;
}

// One stored constraint line: source tag and clean text, cut to CONSTRAINT_LINE_MAX.
function constraintLine(source: string, text: string): string {
  const line = cleanRunnerLine(`(${source}) ${text}`);
  return line.length > CONSTRAINT_LINE_MAX ? `${line.slice(0, CONSTRAINT_LINE_MAX - 1)}…` : line;
}

// The agent's constraint lines: each becomes an (agent) line; a forged source tag is stripped before tagging.
function agentConstraintLines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => constraintLine("agent", line.replace(CONSTRAINT_SOURCE, "")));
}

// The source a constraint line carries; an untagged line reads as the agent's.
const constraintSource = (line: string): string => CONSTRAINT_SOURCE.exec(line)?.[1] ?? "agent";

// Joins constraint lines under the cap: the oldest operator lines go first, then the oldest agent lines; brief lines never.
function capConstraints(lines: string[]): string {
  const kept = lines.filter((line) => line !== "");
  const dropOldest = (source: string) => {
    const at = kept.findIndex((line) => constraintSource(line) === source);
    if (at < 0) return false;
    kept.splice(at, 1);
    return true;
  };
  while (kept.join("\n").length > PAD_SECTION_MAX && (dropOldest("operator") || dropOldest("agent"))) { /* one droppable line went */ }
  const text = kept.join("\n");
  return text.length > PAD_SECTION_MAX ? text.slice(0, PAD_SECTION_MAX) : text;
}

/**
 * The rule-like lines of a text (piece 4): each line or bullet carrying never, always, don't, do not, must not or only,
 * case-insensitive. Bullet markers are stripped, long lines cut, repeats kept once (newest last).
 */
export function extractConstraints(text: string): string[] {
  const lines = String(text ?? "").split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter((line) => line && RULE_LINE.test(line))
    .map((line) => (line.length > CONSTRAINT_LINE_MAX ? `${line.slice(0, CONSTRAINT_LINE_MAX - 1)}…` : line));
  return dedupeLast(lines);
}

/**
 * The runner's writer for the constraints section (piece 4): (brief) lines recorded once at start and (operator)
 * lines as the operator's messages arrive. Lines are tagged and deduped; the cap drops the oldest operator lines
 * first and never a brief line. The agent's own lines are merged by updatePad, never by this path.
 */
export function recordRunnerConstraints(
  cfg: PadConfig, address: string,
  { brief = [], operator = [] }: { brief?: string[]; operator?: string[] },
): Pad | null {
  if (!ADDRESS.test(address || "")) throw new Error("invalid session address");
  const pad = readPad(cfg, address);
  const fresh = [
    ...brief.filter((line) => line.trim()).map((line) => constraintLine("brief", line)),
    ...operator.filter((line) => line.trim()).map((line) => constraintLine("operator", line)),
  ];
  if (!fresh.length) return pad;
  const next: Pad = pad ?? { v: 1, address, updatedAt: 0 };
  next.constraints = capConstraints(dedupeLast([...sectionLines(next.constraints), ...fresh]));
  next.updatedAt = Date.now();
  writeJson(padFile(cfg, address), next);
  return next;
}

/** The tool's view of a pad: every section present. */
export type PadView = { address: string; updatedAt: number } & Record<(typeof PAD_SECTIONS)[number], string>;

/** The pad as plain fields for the tool result; every section present, "" when unset. */
export function padView(pad: Pad | null): PadView {
  const text = (key: (typeof PAD_SECTIONS)[number]) => { const v = pad?.[key]; return typeof v === "string" ? v : ""; };
  return {
    address: pad?.address || "", updatedAt: pad?.updatedAt || 0,
    constraints: text("constraints"), objective: text("objective"), facts: text("facts"), changes: text("changes"),
    verification: text("verification"), dead_ends: text("dead_ends"), plan: text("plan"),
  };
}

/** The pad as injection text: a header line and each non-empty section; "" when there is nothing to inject. */
export function padText(pad: Pad | null): string {
  const parts = PAD_SECTIONS.map((key) => {
    const text = typeof pad?.[key] === "string" ? pad[key].trim() : "";
    return text ? `## ${HEADINGS[key]}\n${text}` : "";
  }).filter(Boolean);
  if (!parts.length) return "";
  return ["[ai-collab] Your session pad: your own notes and the runner's record, kept across compaction, wake and restart. Trust it over your memory of the conversation.", ...parts].join("\n\n");
}
