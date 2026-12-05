// The fetch-origin request: a sandboxed agent asks the runner to bring origin into its sandbox clone.
// The clone has no remote (uploadClone drops it), so only the runner — which holds the openshell handle and the
// host worktree — can fetch. The request and its answer ride the bus, the one channel the sandbox already has;
// the runner answers with fetch-origin-end (runner/runner.ts onNtfy), and this module waits for that answer.
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { encodeEnvelope, parseWireEnvelope } from "./agui.ts";
import { broadcastTopic } from "./config.ts";
import { pollCached, publish, type Cfg } from "./messaging.ts";

export const FETCH_REF_DEFAULT = "main";
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
export type FetchOriginResult = { id: string; status: "done" | "failed" | "pending"; sha?: string; count?: number; why?: string; note?: string };

/** Publish the request to the project's broadcast topic and return its id; the runner owning the session answers. */
export async function requestFetchOrigin(cfg: Cfg, { ref = FETCH_REF_DEFAULT }: { ref?: string } = {}): Promise<string> {
  if (!cfg.session) throw new Error("fetch_origin needs the session label");
  if (!REF.test(ref) || ref.includes("..")) throw new Error(`invalid ref: ${ref}`);
  const id = randomBytes(6).toString("hex");
  await publish(cfg, broadcastTopic(cfg.project), encodeEnvelope("fetch-origin", {
    from: cfg.peer, session: cfg.session, id, ref, ts: new Date().toISOString(),
  }, cfg.wire), { title: "fetch origin request" });
  return id;
}

/** The runner's answer envelope: done carries the sha and commit count, failed the reason. */
export function fetchOriginEnd(cfg: { peer: string; wire: string }, id: string, reason: "done" | "failed", extra: { sha?: string; count?: number; why?: string } = {}): string {
  return encodeEnvelope("fetch-origin-end", { from: cfg.peer, id, reason, ...extra, ts: new Date().toISOString() }, cfg.wire);
}

/** Poll the topic for the answer until the deadline; pending when it has not arrived yet. */
export async function waitForFetchOrigin(cfg: Cfg, id: string, { seconds = 25, since = "", signal }: { seconds?: number; since?: string; signal?: AbortSignal } = {}): Promise<FetchOriginResult> {
  const topic = broadcastTopic(cfg.project);
  const deadline = Date.now() + Math.max(0, seconds) * 1000;
  // Default the cursor to the last second so an answer that raced ahead of the wait is still seen.
  let cursor = since || String(Math.floor(Date.now() / 1000) - 1);
  for (;;) {
    for (const event of await pollCached(cfg, topic, cursor, signal).catch(() => [])) {
      cursor = event.id;
      const e = parseWireEnvelope(event.message);
      if (e?.kind !== "fetch-origin-end" || e.id !== id) continue;
      return {
        id, status: e.reason === "done" ? "done" : "failed",
        ...(typeof e.sha === "string" ? { sha: e.sha } : {}),
        ...(Number.isSafeInteger(e.count) ? { count: e.count as number } : {}),
        ...(typeof e.why === "string" ? { why: e.why } : {}),
        ...(e.reason === "done" && e.count === 0 ? { note: "already up to date: origin has no commits the clone lacks" } : {}),
      };
    }
    if (Date.now() >= deadline) return { id, status: "pending" };
    await delay(400, undefined, { signal }).catch(() => undefined);
    if (signal?.aborted) return { id, status: "pending" };
  }
}
