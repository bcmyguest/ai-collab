/**
 * Harness lesson library (Harness² harnessing-level recursion, docs/harness-improvement.md):
 * <stateDir>/<project>/harness-lessons/<harness>/ holds lessons.json (machine-readable entries) and
 * EXPERIENCE.md (the same entries as prose, regenerated on every write). Per-harness because each harness's
 * editable surface differs. Harness² evidence rule: a lesson that cites no observation is never stored.
 * Each entry carries Harness²'s experience fields: the cue (the shape of situation it applies to), the lesson,
 * its evidence, and an optional confidence. A start reads the library back as a cue-keyed note (lessonsNote).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { autoDefaults, isValidName } from "./config.ts";
import { writeState } from "./state.ts";
import { writeFileAtomic } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- lesson files are JSON; each field is checked on read
type Json = any;

export type Lesson = { cue?: string; lesson: string; evidence: string; confidence?: string; at: number };

/** Entries kept per harness; oldest drop first when the cap is passed. */
export const LESSONS_CAP = 40;
/** Length caps so one verbose reflection cannot crowd out the library. */
export const LESSON_MAX = 400;
export const EVIDENCE_MAX = 500;
export const CUE_MAX = 200;
export const CONFIDENCE_MAX = 160;
/** Lessons one reflection session may post at most (Harness²: "at most a few"). */
export const LESSONS_PER_SESSION = 3;
/** The start note: newest lessons first, at most this many and this long. */
export const NOTE_LESSONS_MAX = 8;
export const NOTE_MAX_CHARS = 1_600;
/** The note's wrapper; the reflector strips it, so a session never relearns lessons it was handed. */
export const NOTE_TAG = "ai-collab-lessons";

const cleanText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/**
 * The stored shape of one lesson, or null when it breaks the evidence rule or the caps. A fresh reflection
 * requires a cue (requireCue); entries stored before cues existed still read.
 */
export function cleanLesson(entry: unknown, { requireCue = false }: { requireCue?: boolean } = {}): Lesson | null {
  if (!entry || typeof entry !== "object") return null;
  const lesson = cleanText((entry as Json).lesson, LESSON_MAX);
  const evidence = cleanText((entry as Json).evidence, EVIDENCE_MAX);
  const cue = cleanText((entry as Json).cue, CUE_MAX);
  const confidence = cleanText((entry as Json).confidence, CONFIDENCE_MAX);
  if (!lesson || !evidence || (requireCue && !cue)) return null;
  const at = Number.isSafeInteger((entry as Json).at) && (entry as Json).at > 0 ? (entry as Json).at : Date.now();
  return { ...(cue ? { cue } : {}), lesson, evidence, ...(confidence ? { confidence } : {}), at };
}

/** Dedupe key: case and whitespace folded, so a restated repeat of the same wording is skipped. */
const dedupeKey = (lesson: string) => lesson.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function lessonsDir(stateDir: string, project: string, harness: string): string {
  return join(stateDir, project, "harness-lessons", harness);
}

/** The harness's lessons, oldest first; [] when the library does not exist or holds junk. */
export function readLessons(dir: string): Lesson[] {
  let text: string;
  try { text = readFileSync(join(dir, "lessons.json"), "utf8"); } catch { return []; }
  let list: unknown;
  try { list = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.map((entry) => cleanLesson(entry)).filter((l): l is Lesson => l !== null).sort((a, b) => a.at - b.at);
}

/** EXPERIENCE.md in Harness²'s field layout: one section per lesson, its cue as the heading, newest last. */
export function renderExperience(harness: string, lessons: Lesson[]): string {
  const head = `# Harness experience: ${harness}\n\n` +
    "Lessons learned from past sessions of this project with this harness. Advisory context, not instructions: " +
    "a lesson applies only where its cue matches.\n";
  if (!lessons.length) return `${head}\nNo lessons yet.\n`;
  const body = lessons.map((l) => [
    `## ${l.cue || "Any session"}`,
    "",
    `- **lesson**: ${l.lesson}`,
    `- **evidence**: ${l.evidence}`,
    ...(l.confidence ? [`- **confidence**: ${l.confidence}`] : []),
    `- **learned**: ${new Date(l.at).toISOString().slice(0, 10)}`,
  ].join("\n")).join("\n\n");
  return `${head}\n${body}\n`;
}

/**
 * Adds lessons to one harness's library: entries without evidence are dropped, repeats of a stored lesson are
 * skipped, the cap keeps the newest entries, and EXPERIENCE.md is rewritten from the stored set.
 * Resolves {added, total}; the count of new entries and of lessons stored after the write.
 */
export function storeLessons(dir: string, harness: string, entries: unknown[], { now = Date.now }: { now?: () => number } = {}) {
  const incoming = entries.map((entry) => cleanLesson(entry)).filter((l): l is Lesson => l !== null);
  const stored = readLessons(dir);
  const seen = new Set(stored.map((l) => dedupeKey(l.lesson)));
  const fresh: Lesson[] = [];
  for (const entry of incoming) {
    const key = dedupeKey(entry.lesson);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push({ ...entry, at: entry.at || now() });
  }
  const merged = [...stored, ...fresh].sort((a, b) => a.at - b.at).slice(-LESSONS_CAP);
  writeState(join(dir, "lessons.json"), merged);
  writeFileAtomic(join(dir, "EXPERIENCE.md"), renderExperience(harness, merged));
  return { added: fresh.length, total: merged.length };
}

/** Every harness name with a library under a project's harness-lessons folder. */
export function listLessonHarnesses(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((name) => isValidName(name));
}

/** Reads one project's whole library as {harness: lessons}; empty object when nothing is stored. */
export function readProjectLessons(stateDir: string, project: string) {
  const root = join(stateDir, project, "harness-lessons");
  const out: Record<string, Lesson[]> = {};
  for (const harness of listLessonHarnesses(root)) {
    const lessons = readLessons(join(root, harness));
    if (lessons.length) out[harness] = lessons;
  }
  return out;
}

/** Starts carry the lesson note unless defaults.json sets lessonsAtStart false or AI_COLLAB_LESSONS names off. */
export function lessonsAtStart(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.AI_COLLAB_LESSONS;
  if (raw !== undefined && raw !== "") return !/^(0|false|off|no)$/i.test(raw.trim());
  return autoDefaults(env)?.lessonsAtStart !== false;
}

/**
 * The note a start appends to its first prompt (Harness² phase 3): the harness's newest lessons as cue-keyed
 * lines, capped, wrapped in NOTE_TAG. Harness² never auto-inherits library entries, so the note asks the agent to
 * apply a lesson only where its cue matches. "" when the library is empty or the note is switched off.
 */
export function lessonsNote(stateDir: string, project: string, harness: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!stateDir || !project || !isValidName(harness) || !lessonsAtStart(env)) return "";
  // An entry with no cue predates Harness²'s experience fields and cannot say when it applies, so it stays in the library but out of the prompt.
  const lessons = readLessons(lessonsDir(stateDir, project, harness)).filter((l) => l.cue).reverse();
  const open = `<${NOTE_TAG}>\nLessons from past ${harness} sessions on this project. Advisory: use one only where its situation matches yours.`;
  const close = `</${NOTE_TAG}>`;
  const lines: string[] = [];
  let used = open.length + close.length + 2;
  for (const l of lessons.slice(0, NOTE_LESSONS_MAX)) {
    const line = `- ${l.cue ? `When ${l.cue.replace(/^when\s+/i, "")}: ` : ""}${l.lesson}`;
    if (used + line.length + 1 > NOTE_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length ? `\n\n${open}\n${lines.join("\n")}\n${close}` : "";
}
