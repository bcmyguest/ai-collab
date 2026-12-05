import { openHistory } from "./history.ts";
import { pollCached, streamEvents, type Cfg, type TransportEvent } from "../../lib/messaging.ts";

export const HISTORY_LIMIT = 500;
const MAX_TOPICS = 40;
const RESUBSCRIBE_MS = 50;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 60_000;
const RATE_LIMIT_MS = 30_000;

type Entry = { events: TransportEvent[]; held: TransportEvent[]; ids: Set<string>; loaded: boolean; used: number; ready?: Promise<void> };
/**
 * Picks, from events older than the window, those to keep readable: candidates in time order, later the events after them.
 * A closing event among the candidates or in later counts as well, so a prompt answered before it left the window is let go.
 */
export type Hold = (topic: string, candidates: TransportEvent[], later: TransportEvent[]) => TransportEvent[];
type Listener = (topic: string, events: TransportEvent[]) => void;

// One bus streaming subscription shared by every browser: history is fetched once per topic, then kept live.
export function createHub(cfg: Cfg, { keep = () => false, hold }: { keep?: (topic: string) => boolean; hold?: Hold } = {}) {
  const history = openHistory(cfg);
  const topics = new Map<string, Entry>();
  const listeners = new Set<Listener>();
  let latestTime = Math.floor(Date.now() / 1000);
  let stream: AbortController | null = null;
  let timer: NodeJS.Timeout | undefined;
  let retry = RETRY_MIN_MS;
  let closed = false;

  function add(topic: string, events: TransportEvent[], { replay = false } = {}): TransportEvent[] {
    const entry = topics.get(topic);
    if (closed) return [];
    if (!replay) events = history.add(topic, events);
    if (!entry?.loaded) return [];
    const added: TransportEvent[] = [];
    for (const ev of events) {
      if (entry.ids.has(ev.id)) continue;
      added.push(ev);
      entry.ids.add(ev.id);
      entry.events.push(ev);
    }
    const dropped = entry.events.splice(0, Math.max(0, entry.events.length - HISTORY_LIMIT));
    for (const ev of dropped) entry.ids.delete(ev.id);
    if (hold && (dropped.length || (entry.held.length && added.length))) {
      // Held events are rechecked against what just arrived; dropped ones against what followed them.
      entry.held = [...hold(topic, entry.held, added), ...(dropped.length ? hold(topic, dropped, entry.events) : [])].slice(-HISTORY_LIMIT);
    }
    if (added.length) for (const listener of listeners) listener(topic, added);
    return added;
  }

  function evict(): void {
    const idle = [...topics].filter(([topic, entry]) => entry.loaded && !keep(topic)).sort((a, b) => a[1].used - b[1].used);
    while (topics.size > MAX_TOPICS && idle.length) topics.delete((idle.shift() as [string, Entry])[0]);
  }

  function schedule(ms: number): void {
    clearTimeout(timer);
    if (!closed) timer = setTimeout(connect, ms);
    timer?.unref?.();
  }

  async function connect(): Promise<void> {
    stream?.abort();
    const names = [...topics].filter(([, entry]) => entry.loaded).map(([topic]) => topic);
    if (closed || !names.length) return;
    const ctrl = new AbortController();
    stream = ctrl;
    let limited = false;
    try {
      for await (const ev of streamEvents(cfg, names, { since: String(latestTime - 1), signal: ctrl.signal, onOpen: () => { retry = RETRY_MIN_MS; } })) {
        add(ev.topic, [ev]);
        latestTime = Math.max(latestTime, ev.time);
      }
    } catch (error) {
      limited = (error as { ntfyStatus?: number }).ntfyStatus === 429;
    }
    if (stream !== ctrl || closed) return;
    schedule(limited ? Math.max(retry, RATE_LIMIT_MS) : retry);
    retry = Math.min(retry * 2, RETRY_MAX_MS);
  }

  // tailBytes: history keeps the newest events when the topic's cache exceeds the poll cap.
  function open(topic: string, { tailBytes = 0 } = {}): Promise<void> | undefined {
    let entry = topics.get(topic);
    if (!entry) {
      const created: Entry = { events: [], held: [], ids: new Set(), loaded: false, used: 0 };
      entry = created;
      topics.set(topic, created);
      created.ready = (async () => {
        let events: TransportEvent[] | undefined;
        try {
          events = await pollCached(cfg, topic, "all", undefined, { tailBytes });
        } catch (error) {
          if (closed) return;
          if (!history.events(topic, 1).length) {
            topics.delete(topic);
            throw error;
          }
        }
        if (closed) return;
        if (events) history.add(topic, events);
        created.loaded = true;
        // Older history is read once for what hold keeps, so an open prompt outlives a restart however much followed it.
        const stored = hold ? history.events(topic) : history.events(topic, HISTORY_LIMIT);
        const recent = stored.slice(-HISTORY_LIMIT);
        if (hold && stored.length > recent.length) created.held = hold(topic, stored.slice(0, -HISTORY_LIMIT), recent).slice(-HISTORY_LIMIT);
        add(topic, recent, { replay: true });
        evict();
        schedule(RESUBSCRIBE_MS);
      })();
    }
    entry.used = Date.now();
    return entry.ready;
  }

  return {
    open,
    record: (event: TransportEvent) => add(event.topic, [event]),
    history,
    events: (topic: string) => topics.get(topic)?.events ?? [],
    /** Events older than the window that hold kept, oldest first. */
    held: (topic: string) => topics.get(topic)?.held ?? [],
    listen(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      stream?.abort();
      history.close();
    },
  };
}
