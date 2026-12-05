// The deploy drain's admission gate (docs/deploy-drain.md): while a hold is on, the runner starts no new turn.
// A turn already running is never touched; it ends on its own and the next one waits here. A hold lapses at its
// deadline, so a deploy that dies mid-drain cannot keep sessions waiting; the deploy renews it while it drains.
import { setTimeout as delay } from "node:timers/promises";

/** The longest one hold request may last; the deploy renews it rather than asking for more. */
export const TURN_HOLD_MAX_MS = 30 * 60_000;
const ADMIT_POLL_MS = 1000;

export type TurnHoldState = { holding: boolean; since?: number; until?: number };
export type TurnHold = {
  hold(ttlMs: number): TurnHoldState;
  release(): TurnHoldState;
  state(): TurnHoldState;
  /** Resolves once no hold is on; rejects when signal aborts (a stopping runner). */
  admit(signal?: AbortSignal): Promise<void>;
};

export function createTurnHold({ now = Date.now, pollMs = ADMIT_POLL_MS }: { now?: () => number; pollMs?: number } = {}): TurnHold {
  let held: { since: number; until: number } | null = null;
  const active = () => {
    if (held && held.until <= now()) held = null;
    return held;
  };
  const state = (): TurnHoldState => {
    const h = active();
    return h ? { holding: true, since: h.since, until: h.until } : { holding: false };
  };
  return {
    hold(ttlMs) {
      const ttl = Math.min(Math.max(Number(ttlMs) || 0, 0), TURN_HOLD_MAX_MS);
      if (ttl === 0) return state();
      const at = now();
      held = { since: active()?.since ?? at, until: at + ttl };
      return state();
    },
    release() {
      held = null;
      return state();
    },
    state,
    async admit(signal) {
      while (active()) await delay(pollMs, undefined, signal ? { signal } : {});
    },
  };
}
