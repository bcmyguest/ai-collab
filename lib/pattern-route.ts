/**
 * The bus's /patterns routes: pattern_list and pattern_status for sessions in an OpenShell sandbox, whose own HOME and
 * state dir hold no catalog and no run files. POST /patterns/<op> with {project, peer, args}; the caller checks match
 * the /tasks routes (lib/task-route.ts): the tool's input schema and a session the project's host registry lists.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { schemaProblem } from "./code-run.ts";
import { listPatterns } from "./catalog/patterns.ts";
import type { Pattern } from "./catalog/records.ts";
import { runStatus } from "./pattern-runs.ts";
import { IDENTITY } from "./surfaces/schema.ts";
import { passJs, type Args } from "./surfaces/types.ts";
import { callerOf, readJson, refuse, reply, type Caller, type HttpError, type TaskHost } from "./task-route.ts";

const FETCH_TIMEOUT_MS = 30_000;
const ROUTE = /^\/patterns\/(list|status)$/;

export const PATTERN_LIST_SCHEMA = { type: "object", required: ["session"], additionalProperties: false, properties: { session: IDENTITY } };
export const PATTERN_STATUS_SCHEMA = {
  type: "object", required: ["run", "session"], additionalProperties: false,
  properties: { run: { type: "string", pattern: "^[a-z0-9]{6,32}$" }, session: IDENTITY },
};

export type PatternOp = "list" | "status";
const SCHEMAS: Record<PatternOp, Record<string, unknown>> = { list: PATTERN_LIST_SCHEMA, status: PATTERN_STATUS_SCHEMA };

/** The pattern_list or pattern_status result, as the host computes it. */
export type PatternReply = { patterns: Pattern[] } | ReturnType<typeof runStatus>;

function run(op: PatternOp, caller: Caller, args: Args, env: NodeJS.ProcessEnv): PatternReply {
  if (op === "list") return { patterns: Object.values(listPatterns(caller, env)) };
  return runStatus(caller, passJs(args.run));
}

/** Answers POST /patterns/<op>; false when the path is not a pattern route. A bus without a host answers 404. */
export async function patternRoute(host: TaskHost | null | undefined, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const match = ROUTE.exec(url.pathname);
  if (!match && url.pathname !== "/patterns" && !url.pathname.startsWith("/patterns/")) return false;
  if (!match) return reply(res, 404, { error: "unknown pattern route" });
  if (req.method !== "POST") return reply(res, 405, { error: "method not allowed" });
  if (!host) return reply(res, 404, { error: "this bus serves no pattern runs" });
  const op = match[1] as PatternOp;
  let caller: Caller;
  let args: Args;
  try {
    const body = await readJson(req);
    args = body.args && typeof body.args === "object" && !Array.isArray(body.args) ? body.args as Args : {};
    const problem = schemaProblem(SCHEMAS[op], args);
    if (problem) throw refuse(400, problem);
    caller = callerOf(host, body, args);
  } catch (error) {
    return reply(res, (error as HttpError).status || 500, { error: (error as HttpError).status ? (error as Error).message : "pattern request failed" });
  }
  // An unknown run answers its message, as pattern_status does on the host.
  try {
    return reply(res, 200, run(op, caller, args, host.env));
  } catch (error) {
    return reply(res, 422, { error: (error as Error).message });
  }
}

/** One pattern read through the bus, as the session cfg; throws the bus's refusal text. */
export async function busPatternCall(cfg: { url: string; token?: string; project: string; peer: string }, op: PatternOp, args: Args): Promise<PatternReply> {
  let res: Response;
  try {
    res = await fetch(`${cfg.url}/patterns/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
      body: JSON.stringify({ project: cfg.project, peer: cfg.peer, args }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`pattern runs unreachable: the bus at ${cfg.url} did not answer (${(error as Error).message})`, { cause: error });
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `bus /patterns/${op} answered ${res.status}`);
  return body;
}
