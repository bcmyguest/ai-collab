// The status word of a decided run-in-terminal request's folded row (web/app/run-requests.tsx).
type Decided = { status: string; exitCode?: number | null; signal?: string | null; timedOut?: boolean; error?: string };

/** "failed" for a run that ended without exit 0 (nonzero exit, signal, timeout or bash start error), "expired" for a stale pending one, else the status. */
export function decidedLabel(request: Decided): string {
  if (request.status === "pending") return "expired";
  if (request.status !== "done") return request.status;
  return request.error || request.timedOut || request.signal || request.exitCode !== 0 ? "failed" : "done";
}
