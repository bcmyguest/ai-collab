/**
 * Phase 4 (docs/harness-improvement.md): contrastive Propose–Probe–Compose, off unless defaults.json
 * sets probe true or AI_COLLAB_PROBE names it on. One lesson and one or more task instances per run:
 * a propose turn drafts a candidate surface file, each task runs once under the current guidance and
 * once under the candidate (read-only one-shot turns), and a judge turn picks a winner per instance.
 * The first task is the motivating instance: a candidate that loses it is re-proposed with the
 * judge's evidence, at most PROBE_DEBUG_ROUNDS rounds (MemPro's Edit/Debug/Terminate), and only then
 * do the remaining instances run. A candidate is adopted only when Pareto-clean — it wins at least
 * one instance and loses none (GEPA's frontier rule at v1 scale). Every run is audited to the
 * surface log. Builder-session probers (real trajectories) are the planned later work on this seam.
 */
import { autoDefaults } from "./config.ts";
import { normalizeSurfacePath, readSurfaceFile, writeSurfaceFile, logSurfaceEdit, readSurfaceLog } from "./harness-surface.ts";
import { lessonKey, lessonsDir, readLessons, type Lesson } from "./lessons.ts";
import { askReflect, reflectModel, type ExecFn } from "./reflect.ts";

const falsy = (value: unknown) => /^(0|false|off|no)$/i.test(String(value ?? "").trim());

/** Phase 4 is opt-in: defaults.json probe true or AI_COLLAB_PROBE on; the env flag wins either way. */
export function probeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.AI_COLLAB_PROBE !== undefined && env.AI_COLLAB_PROBE !== "") return !falsy(env.AI_COLLAB_PROBE);
  return autoDefaults(env)?.probe === true;
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}…`);

// The first top-level {...} span in a reply, quotes and escapes skipped, so prose around it cannot break it.
function objectSpan(text: string): string | null {
  let depth = 0;
  let start = -1;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === "\\") i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"' && depth > 0) quoted = true;
    else if (ch === "{") {
      if (depth++ === 0) start = i;
    } else if (ch === "}" && depth > 0 && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

export function buildProposePrompt({ project, harness, file, current, cue, lesson, debug = "" }: {
  project: string; harness: string; file: string; current: string; cue: string; lesson: string; debug?: string;
}): string {
  return [
    `You edit one file of an agent harness surface so a learned lesson takes effect. Project "${project}", harness "${harness}", file "${file}".`,
    "",
    `Lesson — when ${cue.replace(/^when\s+/i, "")}: ${lesson}`,
    "",
    "Current file content:",
    "---",
    current,
    "---",
    "",
    "Write the new full content of the file so a future session reading it applies the lesson: keep every line not about this lesson, change the minimum that carries it. When the lesson is procedural, name a runnable target (a script, a command) rather than advice.",
    ...(debug ? [
      "",
      `A previous attempt lost the motivating instance. The judge's evidence: "${debug}"`,
      "Write a candidate that wins it: keep what the lesson needs and fix what the evidence names.",
    ] : []),
    "",
    'Answer with one JSON object and nothing else: {"content": "...", "rationale": "..."}',
  ].join("\n");
}

/** The propose reply: candidate content plus its rationale; errors when either is missing. */
export function parsePropose(reply: string): { content: string; rationale: string } | { error: string } {
  const span = objectSpan(String(reply ?? ""));
  if (!span) return { error: "the answer holds no JSON object" };
  let parsed: { content?: unknown; rationale?: unknown };
  try { parsed = JSON.parse(span); } catch (error) { return { error: `not valid JSON: ${(error as Error).message}` }; }
  if (typeof parsed.content !== "string" || !parsed.content.trim()) return { error: "the answer has no content" };
  return { content: parsed.content, rationale: typeof parsed.rationale === "string" ? parsed.rationale.trim() : "" };
}

export function buildProbeTaskPrompt({ project, harness, file, content, task }: {
  project: string; harness: string; file: string; content: string; task: string;
}): string {
  return [
    `You are one probe of an agent harness: answer as the agent would when starting a session on project "${project}" (${harness}) with this guidance already in its context.`,
    "",
    `Guidance under test (${file}):`,
    "---",
    content,
    "---",
    "",
    `Task: ${task}`,
    "",
    "Answer with what you would do and say for this task. Be concrete and brief.",
  ].join("\n");
}

export function buildJudgePrompt({ task, cue, lesson, reference, candidate }: {
  task: string; cue: string; lesson: string; reference: string; candidate: string;
}): string {
  return [
    "Two agents were given the same task with different guidance files. The candidate guidance was written to fix this failure mode:",
    `  when ${cue.replace(/^when\s+/i, "")}: ${lesson}`,
    "",
    `Task: ${task}`,
    "",
    "Reference answer (current guidance):",
    "---",
    clip(reference, 4_000),
    "---",
    "",
    "Candidate answer (proposed guidance):",
    "---",
    clip(candidate, 4_000),
    "---",
    "",
    "Which answer better reflects the lesson — avoiding the failure or taking the better action the lesson names? Only the answers themselves count.",
    "",
    'Answer with one JSON object and nothing else: {"winner": "reference" | "candidate" | "tie", "evidence": "..."}',
  ].join("\n");
}

/** The judge reply; an unknown or missing winner is an error, not a tie. */
export function parseJudge(reply: string): { winner: "reference" | "candidate" | "tie"; evidence: string } | { error: string } {
  const span = objectSpan(String(reply ?? ""));
  if (!span) return { error: "the answer holds no JSON object" };
  let parsed: { winner?: unknown; evidence?: unknown };
  try { parsed = JSON.parse(span); } catch (error) { return { error: `not valid JSON: ${(error as Error).message}` }; }
  if (parsed.winner !== "reference" && parsed.winner !== "candidate" && parsed.winner !== "tie") return { error: `unknown winner "${String(parsed.winner)}"` };
  return { winner: parsed.winner, evidence: typeof parsed.evidence === "string" ? parsed.evidence.trim().slice(0, 300) : "" };
}

export type ProbeInstance = { task: string; winner: "reference" | "candidate" | "tie"; evidence: string };
export type ProbeResult = { adopted: boolean; file: string; rationale: string; instances: ProbeInstance[] };

/** MemPro's Edit/Debug/Terminate: the candidate is re-proposed against the motivating instance at most this many rounds. */
export const PROBE_DEBUG_ROUNDS = 3;

/**
 * One Propose–Probe–Compose run for a lesson against one surface file. Throws when a model turn fails
 * or the candidate is empty; adopts only Pareto-clean wins (≥1 win, 0 losses) by writing the candidate
 * to the surface and auditing the run to the surface log. The first task is the motivating instance:
 * a candidate that loses it is re-proposed with the judge's evidence (at most PROBE_DEBUG_ROUNDS
 * rounds) before the remaining instances run.
 */
export async function probeLesson({ project, root, harness, file, cue, lesson, tasks, env = process.env, now = Date.now, run = null }: {
  project: string; root: string; harness: string; file: string; cue: string; lesson: string; tasks: string[];
  env?: NodeJS.ProcessEnv; now?: () => number; run?: ExecFn | null;
}): Promise<ProbeResult> {
  if (!probeEnabled(env)) throw new Error("phase 4 is off: set defaults.json probe true or AI_COLLAB_PROBE=on to probe");
  if (!tasks.length) throw new Error("probe needs at least one task instance (--task or --from-lesson)");
  const current = readSurfaceFile(root, file);
  if ("error" in current) throw new Error(current.error);
  const model = reflectModel(env);
  const ask = (prompt: string) => askReflect(prompt, { harness: model.harness, model: model.model, env, run });
  const propose = async (debug: string) => {
    const proposal = await ask(buildProposePrompt({ project, harness, file, current: current.content, cue, lesson, debug }));
    if (proposal.status !== "answered") throw new Error(`propose turn failed: ${proposal.detail}`);
    const drafted = parsePropose(proposal.reply);
    if ("error" in drafted) throw new Error(`propose: ${drafted.error}`);
    if (drafted.content.trim() === current.content.trim()) throw new Error("propose: the candidate is identical to the current file");
    return drafted;
  };
  const probeInstance = async (task: string, content: string): Promise<ProbeInstance> => {
    const reference = await ask(buildProbeTaskPrompt({ project, harness, file, content: current.content, task }));
    if (reference.status !== "answered") throw new Error(`probe turn failed: ${reference.detail}`);
    const candidate = await ask(buildProbeTaskPrompt({ project, harness, file, content, task }));
    if (candidate.status !== "answered") throw new Error(`probe turn failed: ${candidate.detail}`);
    const judged = await ask(buildJudgePrompt({ task, cue, lesson, reference: reference.reply, candidate: candidate.reply }));
    if (judged.status !== "answered") throw new Error(`judge turn failed: ${judged.detail}`);
    const verdict = parseJudge(judged.reply);
    if ("error" in verdict) throw new Error(`judge: ${verdict.error}`);
    return { task, ...verdict };
  };
  const [motivating, ...rest] = tasks;
  let drafted = await propose("");
  let first: ProbeInstance;
  for (let round = 1; ; round++) {
    first = await probeInstance(motivating, drafted.content);
    const outcome = first.winner === "candidate" ? "won" : first.winner === "reference" ? "lost" : "tied";
    logSurfaceEdit(root, { t: now(), op: "probe", path: file, by: "probe", note: `round ${round} — ${outcome}${first.evidence ? `: ${clip(first.evidence, 200)}` : ""}` });
    if (first.winner === "candidate" || round === PROBE_DEBUG_ROUNDS) break;
    drafted = await propose(first.evidence);
  }
  const instances: ProbeInstance[] = [first];
  // A motivating loss already fails the Pareto rule, so the remaining instances would only spend turns.
  if (first.winner !== "reference") for (const task of rest) instances.push(await probeInstance(task, drafted.content));
  const wins = instances.filter((i) => i.winner === "candidate").length;
  const losses = instances.filter((i) => i.winner === "reference").length;
  const adopted = wins >= 1 && losses === 0;
  const summary = `won ${wins}, lost ${losses}, tied ${instances.length - wins - losses}${drafted.rationale ? `: ${drafted.rationale}` : ""}`;
  if (adopted) {
    const written = writeSurfaceFile(root, file, drafted.content, { by: "probe", note: `probe adopted (${summary})` });
    if ("error" in written) throw new Error(written.error);
  }
  logSurfaceEdit(root, { t: now(), op: "probe", path: file, by: "probe", note: `${adopted ? "adopted" : "rejected"} — ${clip(summary, 240)}` });
  return { adopted, file, rationale: drafted.rationale, instances };
}

/** The instance a stored lesson motivates: its cue and evidence as one task. */
function lessonInstance(lesson: Lesson): string {
  const cue = (lesson.cue ?? "").replace(/^when\s+/i, "").trim();
  return cue ? `When ${cue}: ${lesson.evidence}` : lesson.evidence;
}

/** `ai-collab probe <harness> --file F (--cue C --lesson L | --from-lesson "text or key") [--task T...]`: one probe run. */
export async function probeCli({ cfg, words, out, err, env = process.env, now = Date.now, run = null }: {
  cfg: { project?: string; root?: string; stateDir?: string }; words: string[]; out: { write: (s: string) => void }; err: { write: (s: string) => void };
  env?: NodeJS.ProcessEnv; now?: () => number; run?: ExecFn | null;
}): Promise<number> {
  if (words.includes("--help") || words.includes("-h")) {
    out.write('usage: ai-collab probe <harness> --file <path> --cue "<cue>" --lesson "<text>" [--task "<task>"...]\n'
      + '   or: ai-collab probe <harness> --file <path> --from-lesson "<lesson text or key>" [--task "<task>"...]\n'
      + "Phase 4: propose a surface edit from a lesson, probe the motivating instance first and re-propose\n"
      + "with the judge's evidence until it wins (at most 3 rounds), then probe the remaining instances;\n"
      + "adopt only Pareto-clean wins (>=1 win, 0 losses). --from-lesson takes the lesson from the library\n"
      + "and builds the instances from its cue, its evidence and the newest recurred verdicts for the file.\n"
      + "Off unless defaults.json probe true or AI_COLLAB_PROBE=on.\n");
    return 0;
  }
  const [harness, ...rest] = words;
  const flags: Record<string, string> = {};
  const tasks: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i];
    const value = rest[++i];
    if (value === undefined || !["--file", "--cue", "--lesson", "--task", "--from-lesson"].includes(name)) {
      err.write('usage: ai-collab probe <harness> --file <path> [--cue "<cue>" --lesson "<text>" | --from-lesson "<lesson text or key>"] [--task "<task>"...]\n');
      return 2;
    }
    if (name === "--task") tasks.push(value);
    else flags[name.slice(2)] = value;
  }
  const fromLesson = flags["from-lesson"];
  if (fromLesson && (flags.cue || flags.lesson)) {
    err.write("ai-collab: probe: --from-lesson replaces --cue and --lesson\n");
    return 2;
  }
  if (!harness || !flags.file || (!fromLesson && (!flags.cue || !flags.lesson))) {
    err.write('ai-collab: probe needs <harness> --file and --cue --lesson or --from-lesson (--task adds instances)\n');
    return 2;
  }
  if (!cfg.root) {
    err.write("ai-collab: probe: no project root for this folder\n");
    return 2;
  }
  let cue = flags.cue ?? "";
  let lesson = flags.lesson ?? "";
  if (fromLesson) {
    if (!cfg.stateDir || !cfg.project) {
      err.write("ai-collab: probe: --from-lesson needs a project with a lesson library\n");
      return 2;
    }
    const key = lessonKey(fromLesson);
    const stored = readLessons(lessonsDir(cfg.stateDir, cfg.project, harness)).find((l) => lessonKey(l.lesson) === key);
    if (!stored) {
      err.write(`ai-collab: probe: no stored lesson matches "${fromLesson}"\n`);
      return 2;
    }
    cue = stored.cue ?? "";
    lesson = stored.lesson;
    // The recorded failure: the lesson's own contrast, then the newest recurred verdicts for this file.
    const recurred: string[] = [];
    const surface = normalizeSurfacePath(flags.file) ?? flags.file;
    for (const entry of readSurfaceLog(cfg.root, 500).filter((e) => e.op === "verdict" && e.verdict === "recurred" && e.path === surface).slice(-3).reverse()) {
      const evidence = String(entry.evidence ?? "").trim();
      if (evidence) recurred.push(evidence);
    }
    tasks.unshift(lessonInstance(stored), ...recurred);
  }
  if (!tasks.length) {
    err.write("ai-collab: probe needs at least one --task instance\n");
    return 2;
  }
  try {
    const result = await probeLesson({ project: cfg.project || "", root: cfg.root, harness, file: flags.file, cue, lesson, tasks, env, now, run });
    for (const instance of result.instances) out.write(`${instance.winner.padEnd(9)} ${instance.task}${instance.evidence ? ` — ${instance.evidence}` : ""}\n`);
    out.write(`${result.adopted ? "adopted" : "rejected"}: ${result.file} (${result.instances.filter((i) => i.winner === "candidate").length} win / ${result.instances.filter((i) => i.winner === "reference").length} lose / ${result.instances.filter((i) => i.winner === "tie").length} tie)\n`);
    return 0;
  } catch (error) {
    err.write(`ai-collab: probe: ${(error as Error).message}\n`);
    return 1;
  }
}
