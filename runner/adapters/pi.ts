// pi adapter: one long-lived `pi --mode rpc` process per session (JSONL on stdin and stdout; docs/pi.md).
// The temmo tools come from pi's built-in MCP; the hooks from the first-party extension lib/pi-extension.mjs, loaded with -e.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../../lib/config.ts";
import { piModels } from "../../lib/models.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { childEnv } from "../../lib/sessions/launch.ts";
import { APPROVALS_ENV, APPROVAL_TITLE } from "../../lib/pi-extension.mjs";
import { checkPi } from "../../lib/pi.ts";
import type { CliBox, CliSandbox } from "./cli-sandbox.ts";
import { createPiSandbox, PI_EXTENSION_IN, piSandboxEnv } from "./pi-sandbox.ts";
import { APPROVAL_REQUESTED, APPROVAL_RESOLVED, PERMISSION_TABLE } from "../contract.ts";

import type { Decision, SessionContext, UserInput } from "../types.d.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- rpc frames and session records are JSON
type Json = any;

type StartOptions = { cwd: string; model?: string; env: Json; resumeFrom?: string; place?: string; project?: string; managed?: boolean; boxId?: string };

const EXTENSION = fileURLToPath(new URL("../../lib/pi-extension.mjs", import.meta.url));
const READY_MS = 30000;
const REQUEST_MS = 30000;
const COMPACT_MS = 600000;
const KILL_MS = 3000;
// Dialog methods wait for an answer; the fire-and-forget ones (notify, setStatus, ...) need none (docs/rpc.md).
const DIALOGS = new Set(["select", "confirm", "input", "editor"]);

/** The tools a mode asks the operator about (PERMISSION_TABLE.pi), empty for an unknown mode. */
export const askFor = (mode: Json): string[] => PERMISSION_TABLE.pi[mode]?.ask ?? [];

const threadOf = (sessionId: string) => `pi#${sessionLabel(sessionId)}`;
const textOf = (content: Json) => (Array.isArray(content) ? content.filter((p: Json) => p?.type === "text").map((p: Json) => p.text).join("\n") : typeof content === "string" ? content : JSON.stringify(content ?? ""));
const lastAssistant = (messages: Json) => [...(Array.isArray(messages) ? messages : [])].reverse().find((m: Json) => m?.role === "assistant");

/** Calls onLine for each line of a stream split on LF only: pi's JSONL may carry U+2028 inside strings, which readline splits on. */
export function jsonLines(stream: Json, onLine: (line: string) => void) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line) onLine(line);
    }
  });
}

/** The pi ImageContent blocks for an input's images (base64 of each file). */
async function imagesOf(input: UserInput) {
  return Promise.all((input.images ?? []).map(async (image) => ({ type: "image", data: (await readFile(image.path)).toString("base64"), mimeType: image.mime })));
}

/** An adapter that starts `bin` (the pi on PATH by default) for each session; `sandbox` runs place openshell sessions in the project's pi sandbox. */
export function createPiAdapter({ env = process.env, stateDir = "", bin, sandbox = null }: { env?: NodeJS.ProcessEnv; stateDir?: string; bin?: string; sandbox?: CliSandbox | null } = {}) {
  const sessions = new Set<Json>();
  const binary = () => bin || findExecutable("pi", childEnv(env).PATH);

  // Stages the project's pi sandbox for one session; a resume passes the record's address, which holds its claim.
  async function openBox(options: StartOptions, ctx: SessionContext): Promise<CliBox | null> {
    if (options.place !== "openshell") return null;
    if (!sandbox) throw new Error("pi has no OpenShell sandbox in this runner");
    return sandbox.open({ project: String(options.project), cwd: options.cwd, home: options.env?.HOME, log: ctx.log, ...(options.boxId ? { id: options.boxId, resume: true } : {}) });
  }

  // Starts pi and waits for get_state, which names the session; resumeFrom is a session file or id.
  async function start(options: StartOptions, ctx: SessionContext, ask: string[]) {
    const file = binary();
    const problem = await checkPi(file, options.env);
    if (problem) throw new Error(problem);
    const tail = [...(options.model ? ["--model", options.model] : []), ...(options.resumeFrom ? ["--session", options.resumeFrom] : [])];
    const box = await openBox(options, ctx);
    // In OpenShell the staged node runs the uploaded pi with the staged extension; the host env stays out of the box.
    const [command, ...args] = box
      ? box.argv(["--mode", "rpc", "-e", PI_EXTENSION_IN, ...tail], piSandboxEnv(options.env, { approvals: APPROVALS_ENV, managed: options.managed === true }))
      : [file, "--mode", "rpc", "-e", EXTENSION, ...tail];
    const child = spawn(command, args, {
      cwd: options.cwd, env: box ? (options.env ?? env) : { ...options.env, TEMMO_OWNED: "pi", [APPROVALS_ENV]: "1" }, stdio: ["pipe", "pipe", "pipe"], shell: false,
    });
    const s: Json = { box, child, ctx, ask, allowed: new Set(), sessionId: "", sessionFile: "", threadId: "", run: null, requests: new Map(), approvals: new Map(), messages: 0, exited: false, stderr: "" };
    sessions.add(s);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { s.stderr = (s.stderr + chunk).slice(-2000); });
    child.stdin.on("error", () => {});
    jsonLines(child.stdout, (line) => {
      let frame;
      try { frame = JSON.parse(line); } catch { return ctx.log(`pi: unparsed line ${line.slice(0, 200)}`); }
      dispatch(s, frame);
    });
    child.on("error", (error: Json) => exited(s, error.message));
    child.on("exit", (code: Json, signal: Json) => exited(s, `pi exited (${signal ?? code})`));
    try {
      const state = await request(s, { type: "get_state" }, READY_MS);
      s.sessionId = String(state?.sessionId ?? "");
      s.sessionFile = String(state?.sessionFile ?? "");
      if (!s.sessionId) throw new Error("pi named no session");
    } catch (error: Json) {
      await stop(s);
      await box?.close(ctx.log);
      throw new Error(`${error.message}${s.stderr ? `: ${s.stderr.trim().slice(-500)}` : ""}`);
    }
    s.threadId = threadOf(s.sessionId);
    return handleFor(s);
  }

  function send(s: Json, frame: Json) {
    if (s.exited) throw new Error("pi is not running");
    s.child.stdin.write(JSON.stringify(frame) + "\n");
  }

  // Sends a command and resolves its response data; a failed response rejects with pi's error.
  function request(s: Json, command: Json, timeoutMs = REQUEST_MS): Promise<Json> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { s.requests.delete(id); reject(new Error(`pi ${command.type} timed out`)); }, timeoutMs);
      s.requests.set(id, { resolve, reject, timer });
      try {
        send(s, { ...command, id });
      } catch (error) {
        clearTimeout(timer);
        s.requests.delete(id);
        reject(error);
      }
    });
  }

  function exited(s: Json, reason: string) {
    if (s.exited) return;
    s.exited = true;
    sessions.delete(s);
    for (const { reject, timer } of s.requests.values()) { clearTimeout(timer); reject(new Error(reason)); }
    s.requests.clear();
    for (const id of s.approvals.keys()) s.ctx.emit({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId: id, status: "cancelled", reason: "cancelled" } });
    s.approvals.clear();
    endRun(s, (runId: string) => ({ type: EventType.RUN_ERROR, message: reason, metadata: { temmo: { runId } } }));
  }

  function runStarted(s: Json) {
    const run = s.run;
    if (!run || run.started) return;
    run.started = true;
    s.ctx.emit({
      type: EventType.RUN_STARTED, threadId: s.threadId, runId: run.runId,
      input: { threadId: s.threadId, runId: run.runId, tools: [], context: [], messages: [{ id: `${run.runId}:input`, role: "user", content: run.text }] },
    });
  }

  function endRun(s: Json, toEvent: Json) {
    const run = s.run;
    if (!run) return;
    s.run = null;
    runStarted({ ...s, run });
    s.ctx.emit(toEvent(run.runId));
  }

  // A tool approval the mode asks about becomes a card; any other is allowed at once.
  function approval(s: Json, frame: Json) {
    let asked: Json = {};
    try { asked = JSON.parse(String(frame.message ?? "")); } catch { /* not ours */ }
    const tool = String(asked?.tool ?? "tool");
    if (!s.ask.includes(tool) || s.allowed.has(tool)) return send(s, { type: "extension_ui_response", id: frame.id, confirmed: true });
    s.approvals.set(frame.id, { tool });
    s.ctx.emit({
      type: EventType.CUSTOM, name: APPROVAL_REQUESTED,
      value: { interruptId: frame.id, reason: "tool_approval", toolCallName: tool, summary: typeof asked?.input === "object" ? JSON.stringify(asked.input) : String(asked?.input ?? "") },
    });
  }

  function answer(s: Json, id: string, confirmed: boolean) {
    s.approvals.delete(id);
    send(s, { type: "extension_ui_response", id, confirmed });
    s.ctx.emit({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId: id, status: "resolved", reason: confirmed ? "allowed" : "denied" } });
  }

  function dispatch(s: Json, frame: Json) {
    switch (frame?.type) {
      case "response": {
        const pending = s.requests.get(frame.id);
        if (!pending) return;
        s.requests.delete(frame.id);
        clearTimeout(pending.timer);
        return frame.success ? pending.resolve(frame.data) : pending.reject(Object.assign(new Error(String(frame.error || `pi ${frame.command} failed`)), { refused: true }));
      }
      case "extension_ui_request":
        if (frame.method === "confirm" && frame.title === APPROVAL_TITLE) return approval(s, frame);
        // No operator sits at this dialog: it is dismissed so pi never waits on it.
        if (DIALOGS.has(frame.method)) send(s, { type: "extension_ui_response", id: frame.id, cancelled: true });
        return;
      case "agent_start": return runStarted(s);
      case "message_start":
        if (frame.message?.role === "assistant") s.messages++;
        return;
      case "message_update": {
        const delta = frame.assistantMessageEvent;
        if (s.run && delta?.type === "text_delta" && delta.delta) {
          runStarted(s);
          s.ctx.emit({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: `${s.run.runId}:${s.messages}`, role: "assistant", delta: String(delta.delta) });
        }
        return;
      }
      case "tool_execution_start":
        if (!s.run) return;
        runStarted(s);
        return s.ctx.emit({ type: EventType.TOOL_CALL_CHUNK, toolCallId: String(frame.toolCallId), toolCallName: String(frame.toolName ?? "tool"), delta: JSON.stringify(frame.args ?? {}) });
      case "tool_execution_end":
        if (!s.run) return;
        return s.ctx.emit({
          type: EventType.TOOL_CALL_RESULT, toolCallId: String(frame.toolCallId), messageId: `${frame.toolCallId}:result`, role: "tool",
          content: textOf(frame.result?.content), metadata: { temmo: { toolCallName: String(frame.toolName ?? "tool"), failed: Boolean(frame.isError) } },
        });
      case "agent_end": {
        // pi retries a transient failure, or recovers an overflow, after this agent_end: the run goes on.
        if (frame.willRetry) return;
        const last = lastAssistant(frame.messages);
        if (s.run?.cancelled || last?.stopReason === "aborted") return endRun(s, (runId: string) => ({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId, outcome: { type: "cancelled" } }));
        if (last?.stopReason === "error") return endRun(s, (runId: string) => ({ type: EventType.RUN_ERROR, message: String(last.errorMessage || "pi run failed"), metadata: { temmo: { runId } } }));
        return endRun(s, (runId: string) => ({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId, outcome: { type: "success" } }));
      }
      case "compaction_start":
        return s.ctx.emit({ type: EventType.STEP_STARTED, stepName: "compact", metadata: { temmo: { compaction: { trigger: frame.reason, phase: "started" } } } });
      case "compaction_end":
        return s.ctx.emit({ type: EventType.STEP_FINISHED, stepName: "compact", metadata: { temmo: { compaction: { phase: frame.aborted || frame.errorMessage ? "failed" : "finished" } } } });
      case "extension_error":
        return s.ctx.log(`pi extension error: ${frame.error ?? JSON.stringify(frame)}`);
    }
  }

  async function stop(s: Json) {
    if (s.exited) return;
    const gone = new Promise<void>((resolve) => s.child.once("exit", () => resolve()));
    s.child.stdin.end();
    s.child.kill("SIGTERM");
    const timer = setTimeout(() => s.child.kill("SIGKILL"), KILL_MS);
    await gone;
    clearTimeout(timer);
  }

  function handleFor(s: Json) {
    return {
      nativeId: s.sessionId,
      async send(input: UserInput) {
        if (s.run) throw new Error("a run is already running");
        const run = { runId: randomUUID(), text: input.text, started: false, cancelled: false };
        s.run = run;
        try {
          const images = await imagesOf(input);
          const answer = await request(s, { type: "prompt", message: input.text, ...(images.length ? { images } : {}) });
          // A prompt pi handled itself (a command) starts no run, so no agent_end will end it.
          if (answer?.disposition === "handled" && s.run === run) endRun(s, (runId: string) => ({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId, outcome: { type: "success" } }));
        } catch (error: Json) {
          if (s.run === run) s.run = null;
          // pi refused the prompt and ran nothing, or the request timed out after pi may have taken it.
          if (error.refused) error.retryable = true;
          else error.mayHaveStarted = true;
          throw error;
        }
        if (s.run === run) runStarted(s);
        return { runId: run.runId };
      },
      async steer(input: UserInput) {
        const images = await imagesOf(input);
        await request(s, { type: "steer", message: input.text, ...(images.length ? { images } : {}) });
      },
      async interrupt() {
        const run = s.run;
        if (!run) return;
        run.cancelled = true;
        await request(s, { type: "abort" });
        if (s.run === run) endRun(s, (runId: string) => ({ type: EventType.RUN_FINISHED, threadId: s.threadId, runId, outcome: { type: "cancelled" } }));
      },
      async compact() {
        if (s.run) throw new Error("pi: finish the running turn before compacting");
        const data = await request(s, { type: "compact" }, COMPACT_MS);
        return Number.isSafeInteger(data?.tokensBefore) ? { before: data.tokensBefore } : {};
      },
      async respond(interruptId: string, decision: Decision) {
        const entry = s.approvals.get(interruptId);
        if (!entry) throw new Error("no open pi approval with that id");
        if (decision.answers) throw new Error("pi approvals take allow or deny, not answers");
        if (decision.behavior === "allow" && decision.scope === "session") s.allowed.add(entry.tool);
        answer(s, interruptId, decision.behavior === "allow");
      },
      async contextUsage() {
        const usage = (await request(s, { type: "get_session_stats" }))?.contextUsage;
        return Number.isSafeInteger(usage?.tokens) ? { tokens: usage.tokens, ...(Number.isSafeInteger(usage.contextWindow) ? { window: usage.contextWindow } : {}) } : null;
      },
      async setModel(model: string) {
        const at = model.indexOf("/");
        if (at <= 0 || at === model.length - 1) throw new Error("pi models are provider/model");
        await request(s, { type: "set_model", provider: model.slice(0, at), modelId: model.slice(at + 1) });
      },
      async setPermissionMode(mode: Json) {
        if (!PERMISSION_TABLE.pi[mode]) throw new Error(`pi has no permission mode ${mode}`);
        s.ask = askFor(mode);
        for (const [id, entry] of [...s.approvals]) if (!s.ask.includes(entry.tool)) answer(s, id, true);
      },
      resumeData: () => (s.sessionFile ? { sessionFile: s.sessionFile } : {}),
      // A boxed session lands its work on the host worktree and releases the sandbox once pi has exited.
      ...(s.box ? { syncBack: (opts?: { commitsOnly?: boolean }) => s.box.syncBack(s.ctx.log, opts), fetchOrigin: (ref: string) => s.box.fetchOrigin(ref) } : {}),
      close: async () => { await stop(s); await s.box?.close(s.ctx.log); },
    };
  }

  return {
    harness: "pi" as const,
    capabilities: { steer: true, images: true, resume: "transcript" as const, permissionModes: Object.keys(PERMISSION_TABLE.pi), places: sandbox ? ["folder", "worktree", "openshell"] : ["folder", "worktree"], openshellTeams: false },
    async available() {
      const problem = await checkPi(binary(), env);
      return problem ? { ok: false, detail: problem } : { ok: true };
    },
    open(options: Json, ctx: SessionContext) {
      return start({ cwd: options.cwd, model: options.model, env: options.env, place: options.place, project: options.project, managed: options.managed }, ctx, options.permission?.ask ?? askFor(options.permissionMode));
    },
    resume(record: Json, ctx: SessionContext, childEnvVars: Json) {
      const resumeFrom = typeof record.resume?.sessionFile === "string" && record.resume.sessionFile ? record.resume.sessionFile : record.nativeId;
      return start({ cwd: record.cwd, model: record.model, env: childEnvVars, resumeFrom, place: record.place, project: record.project, managed: record.managed, boxId: record.address }, ctx, askFor(record.permissionMode));
    },
    async listModels(listEnv: Json) {
      return (await piModels(stateDir, listEnv ?? env)).map((id) => ({ id }));
    },
    async listCommands() {
      return [];
    },
    restore: (record: Json) => sandbox?.restore(record),
    reapplyPolicy: (projects: string[], log?: (line: string) => void) => sandbox?.reapplyPolicy(projects, log) ?? Promise.resolve(),
    release: (record: Json) => (sandbox ? sandbox.release(record) : Promise.resolve(true)),
    // Sandboxes outlive the runner, so boxed sessions resume after a restart.
    async shutdown() {
      await Promise.allSettled([...sessions].map((s) => stop(s)));
    },
  };
}

export default function piAdapter({ env = process.env, stateDir = "" }: { env?: NodeJS.ProcessEnv; stateDir?: string } = {}) {
  return createPiAdapter({ env, stateDir, sandbox: createPiSandbox({ env }) });
}
