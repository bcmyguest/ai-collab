/**
 * The bus's /tasks routes: the host task store for sessions in an OpenShell sandbox, whose own HOME holds no store
 * (docs/tasks.md#sandboxed-sessions). The bus process is the only writer for sandbox callers; every write takes the
 * store's lock like a host write does. POST /tasks/<op> with {project, peer, args}; args carry the caller's session
 * label and are checked against the same input schema the MCP tool publishes.
 *
 * A caller acts only as `peer#args.session`, and only when the host registry of that project lists the session.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { isValidName, loadProjects } from "./config.ts";
import { schemaProblem } from "./code-run.ts";
import { listSessions } from "./sessions/registry.ts";
import { TASK_PRIORITIES, ownedBuilding, openTasks, recordOwnerProgress } from "./tasks.ts";
import { BODY, IDENTITY } from "./surfaces/schema.ts";
import { TASK_LIST_SCHEMA, TASK_UPDATE_SCHEMA, listTasks, taskView, updateTask } from "./surfaces/task-view.ts";
import { passJs, type Args, type SurfaceConfig, type TaskView } from "./surfaces/types.ts";

const BODY_MAX_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
const PEER = /^[a-z0-9-]{1,24}$/;
const ROUTE = /^\/tasks\/(list|update|add|progress)$/;

const TASK_ADD_SCHEMA = {
  type: "object", required: ["title", "session"], additionalProperties: false,
  properties: { title: { type: "string", minLength: 1, maxLength: 300 }, priority: { type: "string", enum: TASK_PRIORITIES }, session: IDENTITY },
};
const TASK_PROGRESS_SCHEMA = {
  type: "object", required: ["text", "session"], additionalProperties: false,
  properties: { text: BODY, session: IDENTITY },
};

export type TaskOp = "list" | "update" | "add" | "progress";
/** Where the routes find projects, registries and stores: the bus process's own environment. */
export type TaskHost = { env: NodeJS.ProcessEnv };
export type Caller = SurfaceConfig & { project: string; peer: string; session: string };
export type HttpError = Error & { status?: number };
/** What each op answers: the task_list and task_update results, the added task, and how many building tasks took a note. */
export type TaskReplies = {
  list: ReturnType<typeof listTasks>;
  update: Awaited<ReturnType<typeof updateTask>>;
  add: { task: ReturnType<typeof taskView> };
  progress: { owned: number; recorded: number };
};
type TaskReply = TaskReplies[TaskOp];

const SCHEMAS: Record<TaskOp, Record<string, unknown>> = { list: TASK_LIST_SCHEMA, update: TASK_UPDATE_SCHEMA, add: TASK_ADD_SCHEMA, progress: TASK_PROGRESS_SCHEMA };

export const refuse = (status: number, message: string): HttpError => Object.assign(new Error(message), { status });

export async function readJson(req: IncomingMessage): Promise<Args> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > BODY_MAX_BYTES) throw refuse(413, "body too large");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* falls through */ }
  throw refuse(400, "bad json");
}

/** The caller's config: a project this host serves and a session its registry lists under that peer. */
export function callerOf(host: TaskHost, body: Args, args: Args): Caller {
  const project = typeof body.project === "string" ? body.project : "";
  const peer = typeof body.peer === "string" ? body.peer : "";
  if (!isValidName(project)) throw refuse(400, "invalid project");
  if (!PEER.test(peer)) throw refuse(400, "invalid peer");
  const cfg = loadProjects(host.env, { host: "operator" }).find((c) => c.project === project);
  if (!cfg) throw refuse(404, `no project ${project} on this host`);
  const address = `${peer}#${args.session}`;
  if (!listSessions(cfg).some((s) => s.id === address)) throw refuse(403, `session ${address} is not registered in project ${project}`);
  return { ...cfg, project, peer, session: String(args.session) };
}

async function run(op: TaskOp, caller: Caller, args: Args, env: NodeJS.ProcessEnv): Promise<TaskReply> {
  switch (op) {
    case "list": return listTasks(openTasks(caller.project, env).list(), passJs(args));
    case "update": return updateTask(caller, passJs(args), env);
    case "add": {
      const task = await openTasks(caller.project, env).add({ title: args.title, ...(args.priority ? { priority: String(args.priority) } : {}) });
      return { task: taskView(task as TaskView) };
    }
    case "progress": {
      const owned = ownedBuilding(caller, env).length;
      return { owned, recorded: owned ? await recordOwnerProgress(caller, String(args.text), env) : 0 };
    }
  }
}

export function reply(res: ServerResponse, status: number, value: unknown): boolean {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
  return true;
}

/** Answers POST /tasks/<op>; false when the path is not a task route. A bus without a host answers 404. */
export async function taskRoute(host: TaskHost | null | undefined, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const match = ROUTE.exec(url.pathname);
  if (!match && url.pathname !== "/tasks" && !url.pathname.startsWith("/tasks/")) return false;
  if (!match) return reply(res, 404, { error: "unknown task route" });
  if (req.method !== "POST") return reply(res, 405, { error: "method not allowed" });
  if (!host) return reply(res, 404, { error: "this bus serves no task store" });
  const op = match[1] as TaskOp;
  let caller: Caller;
  let args: Args;
  try {
    const body = await readJson(req);
    args = body.args && typeof body.args === "object" && !Array.isArray(body.args) ? body.args as Args : {};
    const problem = schemaProblem(SCHEMAS[op], args);
    if (problem) throw refuse(400, problem);
    caller = callerOf(host, body, args);
  } catch (error) {
    return reply(res, (error as HttpError).status || 500, { error: (error as HttpError).status ? (error as Error).message : "task request failed" });
  }
  // The store refuses with a message the caller acts on (unknown task, cycle, bad transition), as on the host.
  try {
    return reply(res, 200, await run(op, caller, args, host.env));
  } catch (error) {
    return reply(res, 422, { error: (error as Error).message });
  }
}

/** One task call through the bus, as the session cfg; throws the bus's refusal text. */
export async function busTaskCall<Op extends TaskOp>(cfg: { url: string; token?: string; project: string; peer: string }, op: Op, args: Args): Promise<TaskReplies[Op]> {
  let res: Response;
  try {
    res = await fetch(`${cfg.url}/tasks/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
      body: JSON.stringify({ project: cfg.project, peer: cfg.peer, args }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`task store unreachable: the bus at ${cfg.url} did not answer (${(error as Error).message})`, { cause: error });
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `bus /tasks/${op} answered ${res.status}`);
  return body;
}
