/**
 * Session pad: one file per session, the six-part recap that keeps a long session on course
 * across compaction, wake and restart (docs/roadmap.md stage 3; arXiv 2611.05306).
 * The agent writes objective, facts, dead ends and plan; changes and verification are runner-owned
 * (piece 3 writes them from activity rows), so updatePad refuses them.
 */
import { join } from "node:path";
import { stripControl } from "./format.ts";
import { readJson, writeJson } from "./store.ts";

// One section's character cap; six capped sections stay small enough to inject at every wake, restart and compaction.
export const PAD_SECTION_MAX = 2000;
// The paper's six parts, in injection order.
export const PAD_SECTIONS = ["objective", "facts", "changes", "verification", "dead_ends", "plan"] as const;
// The four the agent writes; changes and verification belong to the runner (decision 3).
export const PAD_AGENT_SECTIONS = ["objective", "facts", "dead_ends", "plan"] as const;
export const PAD_RUNNER_SECTIONS = ["changes", "verification"] as const;
const ADDRESS = /^[a-z0-9-]+#[a-f0-9]{16}$/;
// The command a verification line records: everything before the outcome, so a re-run replaces its line.
const VERIFY_KEY = ": ";
const HEADINGS: Record<(typeof PAD_SECTIONS)[number], string> = {
  objective: "Objective", facts: "Facts and decisions", changes: "Changes", verification: "Verification", dead_ends: "Dead ends", plan: "Remaining plan",
};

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
 */
export function updatePad(cfg: PadConfig, { label, sections }: { label: string; sections: Record<string, unknown> }): Pad {
  if (!cfg.session || label !== cfg.session) throw new Error("A session can only write its own pad");
  const address = `${cfg.peer}#${label}`;
  if (!ADDRESS.test(address)) throw new Error("invalid session address");
  for (const key of Object.keys(sections)) {
    if ((PAD_RUNNER_SECTIONS as readonly string[]).includes(key)) throw new Error(`${key} is written by the runner; the pad tool refuses it`);
    if (!(PAD_AGENT_SECTIONS as readonly string[]).includes(key)) throw new Error(`${key} is not a pad section you can write`);
    if (typeof sections[key] !== "string") throw new Error(`${key} must be a string`);
  }
  const pad: Pad = readPad(cfg, address) ?? { v: 1, address, updatedAt: 0 };
  for (const key of Object.keys(sections)) {
    const text = stripControl(sections[key]).trim();
    if (text.length > PAD_SECTION_MAX) throw new Error(`${key} is ${text.length} characters; the cap is ${PAD_SECTION_MAX}`);
    pad[key] = text;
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
 */
export function recordRunnerSections(
  cfg: PadConfig, address: string,
  { changes = [], verification = [] }: { changes?: string[]; verification?: string[] },
): Pad | null {
  if (!ADDRESS.test(address || "")) throw new Error("invalid session address");
  const pad = readPad(cfg, address);
  if (!changes.length && !verification.length) return pad;
  const next: Pad = pad ?? { v: 1, address, updatedAt: 0 };
  if (changes.length) next.changes = capLines(dedupeLast([...sectionLines(next.changes), ...changes.map(cleanRunnerLine)]));
  if (verification.length) {
    const fresh = verification.map(cleanRunnerLine);
    const keys = new Set(fresh.map(verifyKey));
    next.verification = capLines(dedupeLast([...sectionLines(next.verification).filter((line) => !keys.has(verifyKey(line))), ...fresh]));
  }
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
    objective: text("objective"), facts: text("facts"), changes: text("changes"),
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
