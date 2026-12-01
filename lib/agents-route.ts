/**
 * The bus's GET /agents route: list_agents for callers without the host's session registry. An agent in an OpenShell
 * sandbox reaches the bus but not `<stateDir>/<project>/registry`, so its own listing is empty.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { isValidName, loadProjects } from "./config.ts";
import { agentDirectory } from "./sessions/registry.ts";

export type DirectoryQuery = { all: boolean; tags: string[] };
/** A project's agent directory; null for a project this host does not serve. */
export type AgentDirectory = (project: string, query: DirectoryQuery) => Record<string, unknown>[] | null;

const TAG = /^[a-zA-Z0-9:./#_-]{1,40}$/;
const TAGS_MAX = 10;
const FETCH_TIMEOUT_MS = 5_000;

/** The host's directory: every registered project's session registry, as list_agents reads it on the host. */
export function hostAgentDirectory(env: NodeJS.ProcessEnv = process.env): AgentDirectory {
  return (project, query) => {
    const cfg = loadProjects(env, { host: "operator" }).find((c) => c.project === project);
    return cfg ? agentDirectory(cfg, query) : null;
  };
}

function reply(res: ServerResponse, status: number, value: unknown): boolean {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
  return true;
}

/** Answers GET /agents?project=P[&all=1][&tag=T]...; false when the path is not /agents. */
export function agentsRoute(directory: AgentDirectory | null | undefined, req: IncomingMessage, res: ServerResponse, url: URL): boolean {
  if (url.pathname !== "/agents") return false;
  if (req.method !== "GET") return reply(res, 405, { error: "method not allowed" });
  if (!directory) return reply(res, 404, { error: "this bus serves no agent directory" });
  const project = url.searchParams.get("project") || "";
  const tags = url.searchParams.getAll("tag");
  if (!isValidName(project)) return reply(res, 400, { error: "invalid project" });
  if (tags.length > TAGS_MAX || !tags.every((t) => TAG.test(t))) return reply(res, 400, { error: "invalid tag" });
  try {
    const agents = directory(project, { all: url.searchParams.get("all") === "1", tags });
    return agents ? reply(res, 200, { agents }) : reply(res, 404, { error: `no project ${project} on this host` });
  } catch {
    return reply(res, 500, { error: "agent directory failed" });
  }
}

/** list_agents through the bus; throws when the bus answers anything but a directory. */
export async function fetchAgents(cfg: { url: string; token?: string; project: string }, { all = false, tags = [] }: Partial<DirectoryQuery> = {}): Promise<Record<string, unknown>[]> {
  const query = new URLSearchParams({ project: cfg.project, ...(all ? { all: "1" } : {}) });
  for (const tag of tags) query.append("tag", tag);
  const res = await fetch(`${cfg.url}/agents?${query}`, {
    headers: cfg.token ? { authorization: `Bearer ${cfg.token}` } : {},
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`bus /agents answered ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.agents)) throw new Error("bus /agents answered no agent list");
  return body.agents;
}
