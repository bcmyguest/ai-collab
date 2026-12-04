// Status words for the run-in-terminal summary line and its rows (web/app/run-requests.tsx).
type Decided = { status: string; exitCode?: number | null; signal?: string | null; timedOut?: boolean; error?: string };

// Summary order: live runs first, then outcomes from most to least common in practice.
const ORDER = ["running", "done", "failed", "rejected", "expired", "refused", "lost"];

/** "failed" for a run that ended without exit 0 (nonzero exit, signal, timeout or bash start error), "expired" for a stale pending one, else the status. */
export function decidedLabel(request: Decided): string {
  if (request.status === "pending") return "expired";
  if (request.status !== "done") return request.status;
  return request.error || request.timedOut || request.signal || request.exitCode !== 0 ? "failed" : "done";
}

/** One line counting runs by decidedLabel, e.g. "Running 2 · 3 done · 1 failed"; "" for none. */
export function runSummary(requests: Decided[]): string {
  const counts = new Map<string, number>();
  for (const request of requests) counts.set(decidedLabel(request), (counts.get(decidedLabel(request)) || 0) + 1);
  const rank = (label: string) => (ORDER.includes(label) ? ORDER.indexOf(label) : ORDER.length);
  return [...counts].sort(([a], [b]) => rank(a) - rank(b))
    .map(([label, count]) => (label === "running" ? `Running ${count}` : `${count} ${label}`)).join(" · ");
}
