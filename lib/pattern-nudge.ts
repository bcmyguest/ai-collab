// A pattern role whose turn ends with no handoff gets a bounded number of nudge turns naming its events; after the last
// one the runner fails it over (or fails the run). The idle reaper (pattern-stall.ts) stays the backstop.
import { autoDefaults } from "./config.ts";
import { enteredAt } from "./pattern-stall.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- run files and owned records are JSON read from disk
type Json = any;

export const NUDGES = 2;

/** The nudge count kept on the owned record: per run and per entry into the role, so a handoff into the role resets it. */
export type NudgeState = { run: string; since: number; count: number };
export type NudgePlan =
  | { action: "none" }
  | { action: "nudge"; state: NudgeState; text: string }
  | { action: "exhausted"; reason: string };

/** defaults.json `patternNudges` (0 turns nudging off), else 2. */
export function patternNudges(env: NodeJS.ProcessEnv = process.env): number {
  const value = (autoDefaults(env) ?? {}).patternNudges;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : NUDGES;
}

/**
 * What follows a successful turn of `address` that ended with no handoff: nothing when the run is not running or the
 * session holds no live role, a nudge while the count for this entry is under `max`, else exhausted.
 */
export function nudgePlan(run: Json, address: string, stored: NudgeState | null | undefined, max: number): NudgePlan {
  if (max <= 0 || run?.status !== "running") return { action: "none" };
  const token = (run.live ?? []).find(({ role, index }: Json) => (run.instances?.[role]?.[index] || (index === 0 ? run.sessions?.[role] : "")) === address);
  if (!token) return { action: "none" };
  const since = enteredAt(run, token.role, token.index);
  const count = stored && stored.run === run.id && stored.since === since ? stored.count : 0;
  if (count >= max) return { action: "exhausted", reason: `ended ${count + 1} turns without a handoff` };
  const events = (run.definition?.handoffs ?? []).filter((h: Json) => h.from === token.role).map((h: Json) => `"${h.on}" -> ${h.to}`);
  const text = [
    `Pattern run ${run.id}, role "${token.role}": your turn ended without a handoff (nudge ${count + 1} of ${max}).`,
    'If your part is done, end your reply with a single line: PATTERN_ADVANCE {"event":"<event>","note":"<optional note>"}',
    `Events you can send: ${events.length ? events.join("; ") : "none"}.`,
    `If you are blocked, send the event that fits and say why in the note. After ${max} nudges with no handoff this role moves to its fallback model, or the run fails.`,
  ].join("\n");
  return { action: "nudge", state: { run: run.id, since, count: count + 1 }, text };
}
