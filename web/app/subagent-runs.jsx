import { Badge } from "@/components/ui/badge";
import { runningCount } from "@/lib/subagent-state";

/** "2 running" for a session's subagent runs; nothing when none run. */
export function RunningCount({ runs = [], now }) {
  const count = runningCount(runs, now);
  return count ? <Badge variant="secondary" className="h-4 shrink-0 whitespace-nowrap px-1.5 text-xs" title="Running subagents">{count} running</Badge> : null;
}
