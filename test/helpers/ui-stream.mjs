import { subscribeUiEvents } from "../../web/lib/ui-events.js";

const base = "http://127.0.0.1:8795";
const DEFAULT_MS = 15_000;

// The caller's deadline, or the default when the caller has none; a wait that never sees
// what it wants must fail with a message, not hang the suite.
function deadline(signal, ms) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}

const timedOut = (stop, signal) => stop.aborted && !signal?.aborted;

function brief(value) {
  if (value === undefined) return "none";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 400 ? text.slice(0, 400) + "..." : text;
}

export async function* sse(response, signal) {
  const abort = new AbortController();
  const body = response.body.pipeThrough(new TransformStream(), { signal: signal ? AbortSignal.any([abort.signal, signal]) : abort.signal });
  let subscription;
  const updates = new ReadableStream({
    start(controller) {
      subscription = subscribeUiEvents(() => Promise.resolve(new Response(body, response)), {
        next: update => controller.enqueue(update),
        error: error => controller.error(error),
        complete: () => controller.close(),
      });
    },
  });
  try {
    yield* updates;
  } finally {
    subscription.unsubscribe();
    abort.abort();
  }
}

export async function firstUpdate(response, name, signal, ms = DEFAULT_MS) {
  const stop = deadline(signal, ms);
  let last;
  try {
    for await (const { event, data } of sse(response, stop)) {
      last = `${event} ${brief(data)}`;
      if (event === name) return data;
      if (event === "problem") throw new Error(data.error);
    }
  } catch (err) {
    if (timedOut(stop, signal)) throw new Error(`timed out after ${ms}ms waiting for event "${name}"; last event: ${last ?? "none"}`);
    throw err;
  }
  if (timedOut(stop, signal)) throw new Error(`timed out after ${ms}ms waiting for event "${name}"; last event: ${last ?? "none"}`);
  throw new Error("stream ended");
}

// State events from a UI stream until one passes the check.
export async function stateWhere(ui, query, check, signal, ms = DEFAULT_MS) {
  const stop = deadline(signal, ms);
  const response = ui.events(new Request(`${base}/api/events?${query}`, { signal: stop }));
  let last;
  try {
    for await (const { event, data } of sse(response)) {
      if (event === "problem") throw new Error(data.error);
      if (event === "state") {
        last = data;
        if (check(data)) return data;
      }
    }
  } catch (err) {
    if (timedOut(stop, signal)) throw new Error(`timed out after ${ms}ms waiting for a state matching "${query}"; last state: ${brief(last)}`);
    throw err;
  }
  if (timedOut(stop, signal)) throw new Error(`timed out after ${ms}ms waiting for a state matching "${query}"; last state: ${brief(last)}`);
  throw new Error("stream ended");
}
