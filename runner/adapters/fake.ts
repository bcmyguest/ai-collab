// Scripted in-process adapter for tests: "approve: <cmd>" asks for approval, "hang" runs until interrupted, else it echoes;
// handle.crash() stands in for the harness process exiting.
import { randomUUID } from "node:crypto";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../../lib/config.ts";
import { APPROVAL_REQUESTED, PERMISSION_MODES } from "../contract.ts";

import type { Decision, SessionContext, UserInput } from "../types.d.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- harness protocol frames, session records and runner requests are JSON
type Json = any;

/** A fake Adapter; calls records every adapter call for assertions. */
export function createFakeAdapter({ harness = "codex", capabilities = {}, openError = null, compact = true } = {}) {
  const calls: Json[] = [];
  let runs = 0;

  function makeHandle(nativeId: Json, ctx: SessionContext) {
    const threadId = `${harness}#${sessionLabel(nativeId)}`;
    let running: Json = null;
    const steered: Json[] = [];

    async function run(runId: string, input: UserInput, settled: Json) {
      ctx.emit({
        type: EventType.RUN_STARTED, threadId, runId,
        input: { threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
      });
      await new Promise((resolve) => setImmediate(resolve));
      const approve = /approve: (.+)/.exec(input.text);
      let outcome: "success" | "cancelled" = "success";
      if (approve) {
        const toolCallId = `c-${runId}`;
        ctx.emit({ type: EventType.TOOL_CALL_CHUNK, toolCallId, toolCallName: "Bash", delta: JSON.stringify({ command: approve[1] }, null, 2) });
        running.interruptId = `i-${runId}`;
        ctx.emit({
          type: EventType.CUSTOM, name: APPROVAL_REQUESTED,
          value: { interruptId: running.interruptId, reason: "tool_approval", toolCallId, toolCallName: "Bash", summary: approve[1] },
        });
        const answer = await settled;
        if (answer.interrupted) outcome = "cancelled";
        else {
          const failed = answer.behavior !== "allow";
          ctx.emit({
            type: EventType.TOOL_CALL_RESULT, toolCallId, messageId: `${toolCallId}:result`, role: "tool",
            content: failed ? "denied by the operator" : `ran ${approve[1]}`,
            metadata: { temmo: { toolCallName: "Bash", failed } },
          });
        }
      } else if (/\bhang\b/.test(input.text)) {
        if ((await settled).interrupted) outcome = "cancelled";
      }
      if (outcome === "success") ctx.emit({
        type: EventType.TEXT_MESSAGE_CHUNK, messageId: `m-${runId}`, role: "assistant", delta: `echo: ${input.text.slice(0, 200)}`,
      });
      running = null;
      ctx.emit({ type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: outcome } });
    }

    return {
      nativeId,
      steered,
      async send(input: UserInput) {
        calls.push({ op: "send", nativeId, text: input.text });
        if (running) throw new Error("fake: a run is already running");
        const runId = `r${++runs}`;
        let release;
        const settled = new Promise((resolve) => { release = resolve; });
        running = { runId, release };
        setImmediate(() => run(runId, input, settled));
        return { runId };
      },
      async steer(input: UserInput) {
        calls.push({ op: "steer", nativeId, text: input.text });
        steered.push(input.text);
      },
      async interrupt() {
        calls.push({ op: "interrupt", nativeId });
        running?.release({ interrupted: true });
      },
      async respond(interruptId: string, decision: Decision) {
        calls.push({ op: "respond", nativeId, interruptId, decision });
        if (running?.interruptId === interruptId) running.release(decision);
      },
      async setPermissionMode(mode: Json) { calls.push({ op: "setPermissionMode", nativeId, mode }); },
      async contextUsage() { return { tokens: 1234, window: 200000 }; },
      // A harness "compaction": reports before/after counts and leaves a compact step in the timeline.
      ...(compact ? {
        async compact() {
          calls.push({ op: "compact", nativeId, running: Boolean(running) });
          if (running) throw new Error(`${harness}: finish the running turn before compacting`);
          ctx.emit({ type: EventType.STEP_FINISHED, stepName: "compact", metadata: { temmo: { compaction: { trigger: "manual", phase: "finished", tokensBefore: 90000, tokensAfter: 20000 } } } });
          return { before: 90000, after: 20000 };
        },
      } : {}),
      resumeData: () => ({ fake: true }),
      crash(reason = "the fake harness process exited") {
        calls.push({ op: "crash", nativeId });
        if (running) ctx.emit({ type: EventType.RUN_ERROR, message: reason, metadata: { temmo: { runId: running.runId } } });
        running = null;
        ctx.exited?.(reason);
      },
      async close() {
        calls.push({ op: "close", nativeId });
        running?.release({ interrupted: true });
      },
    };
  }

  const adapter = {
    harness,
    calls,
    capabilities: { steer: true, images: false, resume: "transcript", permissionModes: PERMISSION_MODES, ...capabilities },
    async available() { return { ok: true }; },
    async open(options: Json, ctx: SessionContext) {
      calls.push({ op: "open", options });
      if (openError) throw new Error(openError);
      return makeHandle(`fake-${randomUUID()}`, ctx);
    },
    async resume(record: Json, ctx: SessionContext) {
      calls.push({ op: "resume", nativeId: record.nativeId, resume: record.resume });
      return makeHandle(record.nativeId, ctx);
    },
    async listModels() { return [{ id: "fake-1", default: true }]; },
    async listCommands(cwd: string) { return [{ name: "/fake", description: `in ${cwd}` }]; },
    async shutdown() { calls.push({ op: "shutdown" }); },
  };
  return adapter;
}
