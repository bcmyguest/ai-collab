// Task fields as agents see them through the MCP and code surfaces.
import { ID_MAX, PROGRESS_MAX, STATUSES, TASK_PRIORITIES, clipProgress, openTasks, priorityOf, sortTasks } from "../tasks.ts";
import { IDENTITY } from "./schema.ts";
import type { SurfaceConfig, TaskView } from "./types.ts";

export const TASK_LIST_SCHEMA = {
  type: "object", required: ["session"], additionalProperties: false,
  properties: {
    status: { type: "string", enum: STATUSES }, query: { type: "string", maxLength: 200 },
    ids: { type: "array", maxItems: 50, items: { type: "string", maxLength: ID_MAX } },
    limit: { type: "integer", minimum: 1, maximum: 200 }, include_done: { type: "boolean" }, session: IDENTITY,
  },
};

export const TASK_UPDATE_SCHEMA = {
  type: "object", required: ["id", "session"], additionalProperties: false,
  properties: {
    id: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", maxLength: 40 },
    priority: { type: "string", enum: TASK_PRIORITIES },
    status: { type: "string", enum: STATUSES },
    title: { type: "string", minLength: 1, maxLength: 300 },
    detail: { type: "string", maxLength: 2000 },
    run: { type: "string", pattern: "^[a-z0-9]{6,32}$" },
    owner: { type: "string", pattern: "^[a-z0-9-]{1,24}#[a-f0-9]{16}$" },
    block_on: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", maxLength: 40 },
    progress: { type: "string", minLength: 1, maxLength: 4000 },
    ask: { type: "string", minLength: 1, maxLength: 500 },
    options: { type: "array", maxItems: 6, items: { type: "string", minLength: 1, maxLength: 80 } },
    clear_question: { type: "boolean" },
    session: IDENTITY,
  },
};

export interface TaskUpdateArgs {
  id: string;
  status?: string;
  title?: string;
  detail?: string;
  run?: string;
  owner?: string;
  priority?: string;
  block_on?: string;
  ask?: string;
  options?: string[];
  clear_question?: boolean;
  progress?: string;
}

export function taskView(task: TaskView) {
  return {
    id: task.id, title: task.title, priority: priorityOf(task), status: task.status, ...(task.detail ? { detail: task.detail } : {}),
    ...(task.owner ? { owner: task.owner } : {}), ...(task.run ? { run: task.run } : {}), blockers: task.blockers,
    last: task.progress.at(-1) ?? null,
    ...(task.question ? { question: task.question } : {}),
    ...(task.review ? { review: task.review } : {}),
  };
}

export const LIST_LIMIT = 30;
export const ROW_NOTE = 160;

const openQuestion = (task: TaskView): string | null => {
  const question = task.question as { text?: string; answer?: unknown } | undefined;
  return question && !question.answer ? String(question.text ?? "") : null;
};

export interface TaskListArgs { status?: string; query?: string; ids?: string[]; limit?: number; include_done?: boolean }

/** A search over the store: compact rows, done tasks only when asked; ids returns those tasks in full. */
export function listTasks(all: TaskView[], args: TaskListArgs) {
  const ids = args.ids ?? [];
  if (ids.length) return { tasks: all.filter((task) => ids.includes(task.id)).map(taskView) };
  const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const text = (task: TaskView) => `${task.id} ${task.title} ${task.detail ?? ""}`.toLowerCase();
  const hits = sortTasks(all).filter((task) => (args.status ? task.status === args.status : args.include_done || task.status !== "done"))
    .filter((task) => words.every((word) => text(task).includes(word)));
  const limit = args.limit ?? LIST_LIMIT;
  return {
    tasks: hits.slice(0, limit).map((task) => ({
      id: task.id, title: task.title, priority: priorityOf(task), status: task.status, ...(task.owner ? { owner: task.owner } : {}),
      ...(task.run ? { run: task.run } : {}), blockers: task.blockers, last: String(task.progress.at(-1)?.text ?? "").slice(0, ROW_NOTE) || null,
      ...(openQuestion(task) ? { asks: openQuestion(task) } : {}), ...(task.review ? { review: true } : {}),
    })),
    total: hits.length,
  };
}

// One task update: patch fields, block_on, and an optional progress note; the note's clipping comes back as a note.
export async function updateTask(cfg: SurfaceConfig, args: TaskUpdateArgs, env: NodeJS.ProcessEnv) {
  const backend = openTasks(cfg.project, env);
  const patch: Record<string, unknown> = {};
  const caller = `${cfg.peer}#${cfg.session}`;
  // owner=you with status=building is a claim: one store write that refuses a task another owner holds (lib/tasks.ts claimTask).
  // It goes first in the patch, so a refused claim writes nothing else.
  const claim = args.owner === caller && args.status === "building";
  if (claim) patch.claim = caller;
  for (const key of ["status", "title", "detail", "run", "owner", "priority"] as const) if (args[key] !== undefined && !(claim && (key === "owner" || key === "status"))) patch[key] = args[key];
  if (args.block_on !== undefined) patch.block = args.block_on;
  if (args.ask !== undefined && args.clear_question) throw new Error("ask and clear_question cannot be combined");
  if (args.options !== undefined && args.ask === undefined) throw new Error("options need ask");
  if (args.ask !== undefined) patch.ask = { text: args.ask, options: args.options, by: `${cfg.peer}#${cfg.session}` };
  if (args.clear_question) patch.ask = null;
  // The changes and the progress note are one store transaction: all of them are validated, or none is written.
  if (args.progress !== undefined) patch.progress = { by: `${cfg.peer}#${cfg.session}`, text: args.progress };
  const notes: string[] = [];
  if (Object.keys(patch).length) await backend.update(args.id, patch, Date.now());
  if (args.progress !== undefined && clipProgress(args.progress).truncated) notes.push(`progress clipped to ${PROGRESS_MAX} characters`);
  return { task: taskView(backend.get(args.id)), ...(notes.length ? { notes } : {}) };
}
