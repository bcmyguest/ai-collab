// The durable start queue: a session start that would pass a harness or harness:model limit (defaults.json
// concurrency.starts) waits here instead of failing, and runs when a live session of that harness or model ends.
// Each waiting start is one "start-queue" workflow on the runner's engine (DBOS or the sqlite log, lib/workflows.ts),
// so the queue survives a runner restart: recovery re-runs the wait step, and boot hands the queue the waiting ids in
// the order they were queued. Admission is in memory: the runner counts live sessions and opening starts per key.
import type { Concurrency } from "./concurrency.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- workflow inputs and start replies are JSON
type Json = any;

export const START_QUEUE = "start-queue";

/** What a queued start carries in its durable input: the start request and the limit it waited on. */
export type QueuedInput = { request: Json; patternRun?: string; harness: string; model?: string; queuedAt: number };
/** A waiting or admitted start, as the runner lists it. */
export type QueuedStart = {
  id: string; project: string; harness: string; model: string | null; queuedAt: number; position: number;
  state: "waiting" | "admitted"; waitingOn: string[]; parent: string | null; patternRun: string | null; patternRole: string | null;
};

/** The keys of limits that bound a start of harness with model: "harness", and "harness:model" when a model is named. */
export function limitKeys(limits: Concurrency["starts"], harness: string, model?: string | null): string[] {
  return [harness, ...(model ? [`${harness}:${model}`] : [])].filter((key) => limits[key] !== undefined);
}

/** True when a session record (or a start's harness and model) counts against key. */
export function countsAgainst(key: string, harness: string, model?: string | null): boolean {
  const at = key.indexOf(":");
  return at === -1 ? key === harness : key.slice(0, at) === harness && key.slice(at + 1) === model;
}

type Entry = {
  id: string; input: QueuedInput; state: "waiting" | "admitted"; handed: boolean;
  resolve: (() => void) | null; reject: ((reason: unknown) => void) | null;
};

/**
 * The in-memory side of the queue. inUse(key) is the runner's count of live sessions and opening starts for key;
 * admitted entries count on top until their start hands over (handoff), so two pumps never admit past a limit.
 * Strict order per key: once an earlier start waits on a key, a later start on that key waits too.
 */
export function createStartQueue({ limits, inUse, onAdmit = () => {} }: {
  limits: () => Concurrency["starts"]; inUse: (key: string) => number; onAdmit?: (id: string) => void;
}) {
  const entries = new Map<string, Entry>();
  // Closed until the runner's boot has handed over every recovered start, so none is admitted ahead of an older one.
  let opened = false;
  const order = () => [...entries.values()].sort((a, b) => a.input.queuedAt - b.input.queuedAt || (a.id < b.id ? -1 : 1));
  const keysOf = (input: QueuedInput) => limitKeys(limits(), input.harness, input.model);
  const reserved = (key: string) => [...entries.values()].filter((e) => e.state === "admitted" && !e.handed && countsAgainst(key, e.input.harness, e.input.model)).length;
  const used = (key: string) => inUse(key) + reserved(key);
  const full = (key: string) => used(key) >= limits()[key];

  function pump(): void {
    if (!opened) return;
    const blocked = new Set<string>();
    for (const entry of order()) {
      if (entry.state !== "waiting") continue;
      const keys = keysOf(entry.input);
      if (keys.some((key) => blocked.has(key) || full(key))) {
        for (const key of keys) blocked.add(key);
        continue;
      }
      entry.state = "admitted";
      onAdmit(entry.id);
      entry.resolve?.();
    }
  }

  return {
    /** The keys a new start of harness and model would wait on now: full ones, and ones an earlier start waits on. */
    waitsOn(harness: string, model?: string | null): string[] {
      const waiting = order().filter((e) => e.state === "waiting");
      return limitKeys(limits(), harness, model).filter((key) => full(key) || waiting.some((e) => keysOf(e.input).includes(key)));
    },
    /** Boot: a recovered queued start, before its wait step runs again, so it keeps its place. */
    expect(id: string, input: QueuedInput): void {
      if (!entries.has(id)) entries.set(id, { id, input, state: "waiting", handed: false, resolve: null, reject: null });
    },
    /** The queued workflow's wait: resolves once admitted; rejects when signal aborts (cancel or runner stop). */
    wait(id: string, input: QueuedInput, signal: AbortSignal): Promise<void> {
      const entry = entries.get(id) ?? { id, input, state: "waiting" as const, handed: false, resolve: null, reject: null };
      entries.set(id, entry);
      return new Promise<void>((resolve, reject) => {
        if (signal.aborted) { entries.delete(id); return reject(signal.reason); }
        const onAbort = () => { entries.delete(id); pump(); reject(signal.reason); };
        signal.addEventListener("abort", onAbort, { once: true });
        entry.resolve = () => { signal.removeEventListener("abort", onAbort); resolve(); };
        entry.reject = reject;
        if (entry.state === "admitted") entry.resolve();
        else pump();
      });
    },
    /** The admitted start registered as opening: its reservation ends, so it counts once. */
    handoff(id: string): void {
      const entry = entries.get(id);
      if (entry) entry.handed = true;
    },
    /** The queued start ended (started, failed or cancelled): frees its place and admits the next. */
    drop(id: string): void {
      entries.delete(id);
      pump();
    },
    has: (id: string) => entries.has(id),
    pump,
    /** Starts admitting; boot calls it once the recovered starts are expected. */
    open(): void {
      opened = true;
      pump();
    },
    /** The waiting and admitted starts in queue order, each with the full keys it waits on. */
    list(): QueuedStart[] {
      return order().map((entry, index) => {
        const { request } = entry.input;
        return {
          id: entry.id, project: request.project, harness: entry.input.harness, model: entry.input.model ?? null, queuedAt: entry.input.queuedAt, position: index + 1,
          state: entry.state, waitingOn: entry.state === "waiting" ? keysOf(entry.input).filter(full) : [],
          parent: typeof request.parent === "string" ? request.parent : null, patternRun: entry.input.patternRun ?? null,
          patternRole: typeof request.patternRole === "string" ? request.patternRole : null,
        };
      });
    },
    /** Waiting starts of a spawn parent, for its child cap: a queued spawn holds its parent's slot. */
    childrenOf(parent: string): string[] {
      return [...entries.values()].filter((e) => e.input.request?.spawn === true && e.input.request.parent === parent && !e.handed).map((e) => e.id);
    },
  };
}
export type StartQueue = ReturnType<typeof createStartQueue>;

/**
 * The queued start's workflow: wait for a slot, then start. The wait step re-runs after a restart, so the start waits
 * again in its old place; a start step cut by a restart is not repeated, since the session workflow it began recovers
 * on its own.
 */
export function startQueueWorkflow({ wait, start }: {
  wait: (id: string, input: QueuedInput, signal: AbortSignal) => Promise<{ skip?: string }>;
  start: (id: string, input: QueuedInput) => Promise<Json>;
}) {
  return async (wf: Json, input: Json) => {
    const turn = await wf.step("queue.wait", () => wait(wf.id, input, wf.signal));
    if (turn?.skip) return { status: "skipped", detail: turn.skip };
    return await wf.step("queue.start", () => start(wf.id, input), {
      onCut: () => ({ status: "failed", detail: "the runner stopped while this queued start opened; a session it opened recovers on its own" }),
    });
  };
}
