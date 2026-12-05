// OpenCode 2 adapter: drives the registered OpenCode service over HTTP and reads its shared /api/event SSE stream.
import { randomUUID } from "node:crypto";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../../lib/config.ts";
import { opencodeRequest, serviceEndpoint } from "../../lib/opencode-api.ts";
import type { OpencodeEndpoint } from "../../lib/opencode-api.ts";
import { OPENCODE_NO_SUBAGENTS } from "../../lib/subagent-guard.ts";
import { createSandboxedOpenCode } from "./opencode-sandbox.ts";
import { APPROVAL_REQUESTED, APPROVAL_RESOLVED, PERMISSION_TABLE } from "../contract.ts";

import type { Decision, SessionContext, UserInput } from "../types.d.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- harness protocol frames, session records and runner requests are JSON
type Json = any;

const NO_SERVICE = "OpenCode service is not running (no loopback url in its service.json)";
const RETRY_MS = 2000;
/** How long a first send waits for the event stream's first resync before it posts anyway. */
const READY_WAIT_MS = 5000;
const PARENT_DEPTH = 8;
const ASK_FALLBACK = "permission";
const enc = encodeURIComponent;

/** The auto-reply actions of a mode (PERMISSION_TABLE.opencode), empty for a mode without them. */
export const autoReplyFor = (mode: Json) => PERMISSION_TABLE.opencode[mode]?.autoReply ?? [];

/** A tool event's call id: `id` in OpenCode 2.2, `callID` before. */
export function callId(data: Json): string {
  return String(data?.callID ?? data?.id ?? "");
}

/** {providerID, modelID} for a "provider/model" name, else undefined. */
export function modelRef(model: Json) {
  const at = typeof model === "string" ? model.indexOf("/") : -1;
  return at > 0 && at < model.length - 1 ? { providerID: model.slice(0, at), modelID: model.slice(at + 1) } : undefined;
}

const autoReplies = (actions: Json, action: Json) => actions.includes("*") || actions.includes(action);
const threadOf = (sessionID: string) => `opencode#${sessionLabel(sessionID)}`;
const summaryOf = (req: Json) => (typeof req.message === "string" && req.message) || (Array.isArray(req.resources) ? req.resources.map(String).join(" ") : "");
const contentText = (content: Json) => (typeof content === "string" ? content : JSON.stringify(content ?? ""));
const errorText = (data: Json) => (typeof data.error === "string" && data.error) || data.error?.message || data.message || "OpenCode run failed";
// The HTTP status a provider error carries, from the error itself or the event data; undefined when neither names one.
const statusOf = (data: Json) => {
  const raw = data.status ?? data.statusCode ?? data.error?.status ?? data.error?.statusCode ?? data.error?.data?.statusCode;
  const status = Number(raw);
  return Number.isInteger(status) && status > 0 ? status : undefined;
};
// OpenCode 2.2.6 Session.Info has no status: idle once time.idle is set and not older than time.busy.
const isIdle = (session: Json) => typeof session?.time?.idle === "number" && (typeof session.time.busy !== "number" || session.time.idle >= session.time.busy);
const sleep = (ms: Json, signal: Json) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** The `data:` payload of each event in an SSE body. */
export async function* sseData(body: Json) {
  const decoder = new TextDecoder();
  let buffer = "";
  let data = [];
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line === "") {
        if (data.length) yield data.join("\n");
        data = [];
      } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  }
}

export default function openCodeAdapter({ env = process.env } = {}) {
  return withOpenShell(createOpenCodeAdapter({ env }), createSandboxedOpenCode({ env, makeAdapter: (endpoint) => createOpenCodeAdapter({ env, endpoint }) }));
}

/** The host adapter, with place openshell sessions sent to their project sandbox's server instead (opencode-sandbox.ts). */
export function withOpenShell(host: ReturnType<typeof createOpenCodeAdapter>, sandboxed: ReturnType<typeof createSandboxedOpenCode>) {
  return {
    ...host,
    capabilities: { ...host.capabilities, places: ["folder", "worktree", "openshell"] },
    open: (options: Json, ctx: SessionContext) => (options.place === "openshell" ? sandboxed.open(options, ctx) : host.open(options, ctx)),
    resume: (record: Json, ctx: SessionContext, env?: Json) => (record.place === "openshell" ? sandboxed.resume(record, ctx, env) : host.resume(record, ctx)),
    restore: (record: Json) => sandboxed.restore(record),
    reapplyPolicy: (projects: string[], log?: (line: string) => void) => sandboxed.reapplyPolicy(projects, log),
    release: (record: Json) => sandboxed.release(record),
    async shutdown() {
      await Promise.allSettled([host.shutdown(), sandboxed.shutdown()]);
    },
  };
}

/**
 * An adapter over the OpenCode service that env locates, or over `endpoint` when given (a sandboxed server);
 * retryMs paces event-stream reconnects.
 */
export function createOpenCodeAdapter({ env = process.env, retryMs = RETRY_MS, endpoint }: { env?: NodeJS.ProcessEnv; retryMs?: number; endpoint?: () => OpencodeEndpoint | null } = {}) {
  const sessions = new Map(); // OpenCode session id -> {sessionID, ctx, threadId, autoReply, run, tools}
  const pending = new Map(); // open approval request id -> {sessionID (asking session), owner (owned session id), action}
  const inflight = new Set(); // approval ids being auto-replied
  const answering = new Set(); // approval ids whose reply POST is in flight
  const owners = new Map(); // child session id -> owned session id, or null when no owned session sits above it
  let stream: Json = null; // {ac, ready, markReady}: the one /api/event subscription every session shares

  const service = () => (endpoint ? endpoint() : serviceEndpoint(env));
  const request = (method: string, path: string, body?: unknown) => opencodeRequest(method, path, { body, env, endpoint: service() });

  async function call(method: Json, path: Json, body?: Json) {
    const r = await request(method, path, body);
    if (!r.ok) throw new Error(`OpenCode ${method} ${path} failed: ${r.error}`);
    return r.body;
  }

  // The session that asked: a subagent child of an owned session asks under its own id.
  const askerOf = (s: Json, req: Json) => (typeof req.sessionID === "string" && req.sessionID ? req.sessionID : s.sessionID);

  function surface(s: Json, req: Json) {
    pending.set(req.id, { sessionID: askerOf(s, req), owner: s.sessionID, action: String(req.action || ASK_FALLBACK) });
    s.ctx.emit({
      type: EventType.CUSTOM, name: APPROVAL_REQUESTED,
      value: { interruptId: req.id, reason: "tool_approval", toolCallName: String(req.action || ASK_FALLBACK), summary: summaryOf(req) },
    });
  }

  // An ask the mode auto-answers gets `once`; a failed auto-reply falls back to an approval card.
  function ask(s: Json, req: Json) {
    if (!req?.id || pending.has(req.id) || inflight.has(req.id) || answering.has(req.id)) return;
    if (!autoReplies(s.autoReply, req.action)) return surface(s, req);
    inflight.add(req.id);
    call("POST", `/api/session/${enc(askerOf(s, req))}/permission/${enc(req.id)}/reply`, { decision: "once" })
      .catch(() => surface(s, req))
      .finally(() => inflight.delete(req.id));
  }

  // Answers an open approval; the entry leaves `pending` first so the reply event does not resolve it twice.
  // `answering` keeps a resync from raising a second card while the reply is in flight.
  async function answer(id: Json, body: Json) {
    const entry = pending.get(id);
    pending.delete(id);
    answering.add(id);
    try {
      await call("POST", `/api/session/${enc(entry.sessionID)}/permission/${enc(id)}/reply`, body);
    } catch (error: Json) {
      pending.set(id, entry);
      throw error;
    } finally {
      answering.delete(id);
    }
  }

  // The execution id of a session.execution.* event; "" when the event carries none.
  const executionOf = (data: Json) => String(data.executionID ?? "");
  // Once our execution has started, only its completion ends the run. Before that, a completion ends it (existing test).
  const ours = (s: Json, data: Json) => Boolean(s.run) && (!s.run.started || s.run.execution === executionOf(data));

  function runStarted(s: Json, data: Json) {
    const run = s.run;
    if (!run || run.started) return;
    run.started = true;
    run.execution = executionOf(data);
    s.ctx.emit({
      type: EventType.RUN_STARTED, threadId: s.threadId, runId: run.runId,
      input: { threadId: s.threadId, runId: run.runId, tools: [], context: [], messages: [{ id: `${run.runId}:input`, role: "user", content: run.text }] },
    });
  }

  // Ends the run this handle started; executions it did not start emit nothing.
  function endRun(s: Json, toEvent: Json) {
    const run = s.run;
    if (!run) return;
    s.run = null;
    s.ctx.emit(toEvent(run.runId));
  }

  function toolResult(s: Json, data: Json, failed: Json) {
    if (!s.run) return;
    s.ctx.emit({
      type: EventType.TOOL_CALL_RESULT, toolCallId: callId(data), messageId: `${callId(data)}:result`, role: "tool",
      content: failed ? errorText(data) : contentText(data.content),
      metadata: { temmo: { toolCallName: s.tools.get(callId(data)) ?? "tool", failed } },
    });
  }

  function replied(data: Json) {
    const entry = pending.get(data.requestID);
    if (!entry) return;
    pending.delete(data.requestID);
    sessions.get(entry.owner)?.ctx.emit({
      type: EventType.CUSTOM, name: APPROVAL_RESOLVED,
      value: { interruptId: data.requestID, status: "resolved", reason: data.reply === "reject" ? "denied" : "allowed" },
    });
  }

  // The owned session above a child session, found through the parentID chain of the service, walked from `start`.
  // Resolves the owner id, null when no owned session sits above, or undefined when a lookup failed (not cached).
  async function parentOwner(start: Json) {
    let id = start;
    for (let depth = 0; depth < PARENT_DEPTH; depth++) {
      const r = await request("GET", `/api/session/${enc(id)}`);
      if (!r.ok) return undefined;
      id = typeof r.body?.data?.parentID === "string" ? r.body.data.parentID : "";
      if (!id) return null;
      if (sessions.has(id)) return id;
    }
    return null;
  }

  // The owned session above a child session; undefined when none is owned. Each child is looked up once per adapter.
  async function ownerOf(sessionID: string, parentID: Json) {
    if (!owners.has(sessionID)) {
      const found = await parentOwner(parentID ?? sessionID);
      if (found === undefined) return undefined;
      owners.set(sessionID, found);
    }
    return sessions.get(owners.get(sessionID) ?? "");
  }

  function dispatch(event: Json) {
    const data = event?.data ?? {};
    if (event?.type === "permission.replied") return replied(data);
    // An ask from a subagent child is handled for the owned session; the event may name no parentID, so the service tells.
    const asked = event?.type === "permission.asked";
    const s = sessions.get(data.sessionID) ?? (asked ? sessions.get(data.parentID) : undefined);
    if (!s && asked && typeof data.sessionID === "string" && data.sessionID) {
      const parentID = typeof data.parentID === "string" ? data.parentID : undefined;
      return ownerOf(data.sessionID, parentID).then((owner) => { if (owner) ask(owner, data); }).catch(() => {});
    }
    if (!s || (!asked && s.sessionID !== data.sessionID)) return;
    switch (event.type) {
      case "permission.asked": return ask(s, data);
      case "session.execution.started": return runStarted(s, data);
      case "session.execution.succeeded":
        return ours(s, data) && endRun(s, (runId: string) => ({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId, outcome: { type: "success" } }));
      case "session.execution.interrupted":
        return ours(s, data) && endRun(s, (runId: string) => ({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId, outcome: { type: "cancelled" } }));
      case "session.execution.failed": {
        // The provider's HTTP status rides in the RUN_ERROR metadata, so lib/limits.ts can classify a bare 429 (UNVERIFIED field names).
        const status = statusOf(data);
        return ours(s, data) && endRun(s, (runId: string) => ({ type: EventType.RUN_ERROR, message: errorText(data), metadata: { temmo: { runId, ...(status ? { status } : {}) } } }));
      }
      case "session.text.ended":
        if (s.run) {
          s.run.texted = true;
          s.ctx.emit({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: data.assistantMessageID, role: "assistant", delta: String(data.text ?? "") });
        }
        return;
      // OpenCode 2.2 names the tool on input.started and keys calls by id; earlier builds sent callID and name on called.
      case "session.tool.input.started":
        if (data.name) s.tools.set(callId(data), String(data.name));
        return;
      case "session.tool.called": {
        if (!s.run) return;
        const id = callId(data);
        const name = String(data.name ?? s.tools.get(id) ?? "tool");
        s.tools.set(id, name);
        return s.ctx.emit({ type: EventType.TOOL_CALL_CHUNK, toolCallId: id, toolCallName: name, delta: JSON.stringify(data.input ?? {}) });
      }
      case "session.tool.success": return toolResult(s, data, false);
      case "session.tool.failed": return toolResult(s, data, true);
      case "session.compaction.started":
        return s.ctx.emit({ type: EventType.STEP_STARTED, stepName: "compact", metadata: { temmo: { compaction: { trigger: data.reason, phase: "started" } } } });
      case "session.compaction.ended":
        return s.ctx.emit({ type: EventType.STEP_FINISHED, stepName: "compact", metadata: { temmo: { compaction: { phase: "finished" } } } });
      case "session.compaction.failed":
        return s.ctx.emit({ type: EventType.STEP_FINISHED, stepName: "compact", metadata: { temmo: { compaction: { phase: "failed" } } } });
    }
  }

  // Events missed while the stream was down: an idle session recovers or ends its open run; asks the server no longer lists close.
  async function resync() {
    for (const s of [...sessions.values()]) {
      if (s.run) {
        const status = await request("GET", `/api/session/${enc(s.sessionID)}`);
        if (status.ok && isIdle(status.body?.data)) await recoverRun(s);
      }
      const r = await request("GET", `/api/session/${enc(s.sessionID)}/permission`);
      if (!r.ok || !Array.isArray(r.body?.data)) continue;
      const listed = new Set(r.body.data.map((req: Json) => req?.id));
      for (const [id, entry] of [...pending]) {
        if (entry.owner !== s.sessionID || entry.sessionID !== s.sessionID || listed.has(id) || answering.has(id)) continue;
        pending.delete(id);
        s.ctx.emit({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId: id, status: "cancelled", reason: "cancelled" } });
      }
      for (const req of r.body.data) ask(s, req);
    }
  }

  // Ends a run whose terminal event arrived while the stream was down. The server says the session is idle, so the
  // turn is over: its finished assistant message is replayed and the run ends as a success. A run that failed, or
  // that left no message of its own, keeps the error so the operator sees the gap rather than a silent stop.
  async function recoverRun(s: Json) {
    const run = s.run;
    const r = await request("GET", `/api/session/${enc(s.sessionID)}/message?limit=5&order=desc`);
    if (s.run !== run) return; // a live event or an interrupt settled the run while the server was being read
    const mine = (m: Json) => m?.type === "assistant" && typeof m?.time?.completed === "number" && m.time.completed >= run.startedAt;
    const last = (r.ok && Array.isArray(r.body?.data) ? r.body.data : []).find(mine);
    if (!last || last.finish === "error") {
      endRun(s, (runId: string) => ({ type: EventType.RUN_ERROR, message: "the OpenCode run ended while the event stream was down", metadata: { temmo: { runId } } }));
      return;
    }
    const text = (Array.isArray(last.content) ? last.content : [])
      .filter((p: Json) => p?.type === "text")
      .map((p: Json) => String(p.text ?? ""))
      .join("");
    // Text already streamed for this run is not replayed: the operator has the partial, and a second copy reads as a repeat.
    if (text && !run.texted) s.ctx.emit({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: String(last.id), role: "assistant", delta: text });
    endRun(s, (runId: string) => ({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId, outcome: { type: "success" } }));
  }

  function ensureStream() {
    if (stream) return;
    const ac = new AbortController();
    let markReady = () => {};
    const ready = new Promise<void>((resolve) => { markReady = resolve; });
    stream = { ac, ready, markReady };
    listen(ac).catch(() => {}).finally(markReady);
  }

  // Resolves once the stream has connected and resynced, or after READY_WAIT_MS when the service is slow to answer.
  async function streamReady() {
    const current = stream;
    if (!current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([current.ready, new Promise<void>((resolve) => { timer = setTimeout(resolve, READY_WAIT_MS); })]);
    clearTimeout(timer);
  }

  async function listen(ac: Json) {
    const { signal } = ac;
    while (!signal.aborted && sessions.size) {
      try {
        const ep = service();
        if (!ep) throw new Error(NO_SERVICE);
        const res = await fetch(`${ep.url}/api/event`, {
          headers: { accept: "text/event-stream", ...(ep.auth ? { authorization: ep.auth } : {}) }, signal,
        });
        if (!res.ok) throw new Error(`event stream answered ${res.status}`);
        await resync();
        if (stream?.ac === ac) stream.markReady();
        for await (const data of sseData(res.body)) {
          try { dispatch(JSON.parse(data)); } catch { /* a malformed event is skipped */ }
        }
      } catch (error: Json) {
        if (signal.aborted) break;
        for (const s of sessions.values()) s.ctx.log(`OpenCode event stream: ${error.message}; reconnecting`);
      }
      if (!signal.aborted) await sleep(retryMs, signal);
    }
    // No await between the loop test and this reset, so ensureStream never sees a stale stream.
    if (stream?.ac === ac) stream = null;
  }

  function attach(sessionID: string, ctx: SessionContext, autoReply: Json) {
    const s = { sessionID, ctx, threadId: threadOf(sessionID), autoReply, run: null, tools: new Map() };
    sessions.set(sessionID, s);
    ensureStream();
    return handleFor(s);
  }

  function handleFor(s: Json) {
    const path = `/api/session/${enc(s.sessionID)}`;
    return {
      nativeId: s.sessionID,
      async send(input: UserInput) {
        if (s.run) throw new Error("a run is already running");
        // A queued prompt leaves the session idle for a moment; a first resync that already saw this run would end it
        // as lost. The first input after an attach (a resume after a restart included) waits for that resync.
        await streamReady();
        if (s.run) throw new Error("a run is already running");
        const run = { runId: randomUUID(), text: input.text, started: false, startedAt: Date.now(), texted: false };
        s.run = run;
        try {
          await call("POST", `${path}/prompt`, { text: input.text, delivery: "queue", resume: true });
        } catch (error: Json) {
          if (s.run === run) s.run = null;
          throw error;
        }
        return { runId: run.runId };
      },
      async steer(input: UserInput) {
        await call("POST", `${path}/prompt`, { text: input.text, delivery: "steer", resume: true });
      },
      async interrupt() {
        const run = s.run;
        if (!run) return;
        await call("POST", `${path}/interrupt`);
        if (s.run === run) {
          s.run = null;
          s.ctx.emit({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId: run.runId, outcome: { type: "cancelled" } });
        }
      },
      // POST /api/session/<id>/compact (operation session.compact); the service emits session.compaction.* events.
      async compact() {
        if (s.run) throw new Error("opencode: finish the running turn before compacting");
        await call("POST", `${path}/compact`, {});
        return {};
      },
      async respond(interruptId: string, decision: Decision) {
        const entry = pending.get(interruptId);
        if (!entry || entry.owner !== s.sessionID) throw new Error("no open OpenCode approval with that id");
        if (decision.answers) throw new Error("OpenCode approvals take allow or deny, not answers");
        const body = decision.behavior === "allow" ? { decision: "once" } : { decision: "reject", message: decision.message };
        await answer(interruptId, body);
      },
      async setPermissionMode(mode: Json) {
        if (!PERMISSION_TABLE.opencode[mode]) throw new Error(`OpenCode has no permission mode ${mode}`);
        s.autoReply = autoReplyFor(mode);
        for (const [id, entry] of [...pending]) {
          if (entry.owner === s.sessionID && autoReplies(s.autoReply, entry.action)) {
            await answer(id, { decision: "once" }).catch(() => {});
          }
        }
      },
      async close() {
        if (sessions.get(s.sessionID) === s) sessions.delete(s.sessionID);
        for (const [id, entry] of [...pending]) if (entry.owner === s.sessionID) pending.delete(id);
        s.run = null;
        if (!sessions.size && stream) {
          stream.ac.abort();
          stream = null;
        }
      },
    };
  }

  return {
    harness: "opencode",
    capabilities: { steer: true, images: false, resume: "transcript", permissionModes: Object.keys(PERMISSION_TABLE.opencode) },
    async available() {
      if (!service()) return { ok: false, detail: NO_SERVICE };
      const r = await request("GET", "/api/info");
      return r.ok ? { ok: true } : { ok: false, detail: r.error };
    },
    async open(options: Json, ctx: SessionContext) {
      const ref = modelRef(options.model);
      // OpenCode 2.x session create takes the model as {providerID, id}.
      const model = ref ? { providerID: ref.providerID, id: ref.modelID } : undefined;
      // A managed session's own permission rules deny native subagents; the shared service config stays untouched.
      const created = await call("POST", "/api/session", { location: { directory: options.cwd }, ...(model ? { model } : {}), ...(options.managed ? { permissions: [...OPENCODE_NO_SUBAGENTS] } : {}) });
      const id = created?.data?.id;
      if (typeof id !== "string" || !id) throw new Error("OpenCode created no session");
      return attach(id, ctx, options.permission?.autoReply ?? []);
    },
    async resume(record: Json, ctx: SessionContext) {
      await call("GET", `/api/session/${enc(record.nativeId)}`);
      if (record.managed) await call("PATCH", `/api/session/${enc(record.nativeId)}`, { permissions: [...OPENCODE_NO_SUBAGENTS] });
      return attach(record.nativeId, ctx, autoReplyFor(record.permissionMode));
    },
    async listModels() {
      const body = await call("GET", "/api/model");
      return (Array.isArray(body?.data) ? body.data : []).flatMap((m: Json) => {
        const modelID = m?.id ?? m?.modelID;
        return typeof m?.providerID === "string" && typeof modelID === "string" ? [{ id: `${m.providerID}/${modelID}` }] : [];
      });
    },
    async listCommands() {
      const body = await call("GET", "/api/command");
      return (Array.isArray(body?.data) ? body.data : []).flatMap((c: Json) =>
        typeof c?.name === "string" ? [{ name: c.name, ...(typeof c.description === "string" ? { description: c.description } : {}) }] : []);
    },
    async shutdown() {
      stream?.ac.abort();
      stream = null;
      sessions.clear();
      pending.clear();
    },
  };
}
