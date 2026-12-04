/**
 * request_approval: the agent asks the operator's phone to allow one exact tool call (docs/security.md#signed-approvals).
 * The card carries the call's exact input, so the UI server hashes and summarises what it signs itself. Only a reply
 * the bus stamped operator-verified counts, and an Allow counts only with a token that verifies for this card, session,
 * tool and input; it is stored for the PreToolUse gate (lib/signed-approval.ts takeApproval). Anything else keeps waiting.
 */
import { randomBytes } from "node:crypto";
import { broadcastTopic } from "./config.ts";
import { fitApprovalEnvelope, text } from "./approval-card.ts";
import { publish, streamEvents, type Cfg } from "./messaging.ts";
import { deepLink } from "./deep-link.ts";
import { alertPriority, readAlertLevel } from "./alerts.ts";
import { approvalEnd, waitForOperatorReply } from "./operator.ts";
import { sendReceipts } from "./receipts.ts";
import { approvalsDir, savePendingApproval, trustedApprovalKeys, verifyApproval } from "./signed-approval.ts";

export const SIGNED_TOOL_MAX = 128;
export const SIGNED_WAIT_DEFAULT_S = 300;
export const SIGNED_WAIT_MAX_S = 600;
const REASON_MAX = 200;
const SUMMARY_MAX = 300;
const END_TIMEOUT_MS = 1500;
const ALLOW_SIGNED = /^allow\s+(signed:\S+)$/i;
const DENY = /^deny$/i;

type Send = typeof publish;
type Stream = typeof streamEvents;
export type SignedRequest = { tool: string; input: Record<string, unknown>; reason?: string; seconds?: number; signal?: AbortSignal; now?: () => number; stream?: Stream; send?: Send; env?: NodeJS.ProcessEnv };
export type SignedResult = { status: "approved"; id: string; expiresAt: number; note: string } | { status: "denied" | "timeout" | "skipped" | "cancelled" | "afk-off"; id: string };

/** The one-line card summary the UI shows for a signed-approval request: reason and the input, both from the card. */
export function signedSummary(reason: unknown, input: unknown): string {
  const why = text(reason, REASON_MAX);
  return text([why, JSON.stringify(input)].filter(Boolean).join(": "), SUMMARY_MAX);
}

/** Posts the card, waits for a verified, correctly signed Allow or a verified Deny, and closes the card. */
export async function requestSignedApproval(cfg: Cfg, { tool, input, reason = "", seconds = SIGNED_WAIT_DEFAULT_S, signal, now = Date.now, stream = streamEvents, send = publish, env = process.env }: SignedRequest): Promise<SignedResult> {
  if (!cfg.session) throw new Error("request_approval needs this session's label");
  if (typeof tool !== "string" || !tool || tool.length > SIGNED_TOOL_MAX) throw new Error("tool must be the blocked tool's name");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("input must be the blocked call's exact input object");
  const id = randomBytes(6).toString("hex");
  const t0 = now();
  const deadline = t0 + Math.max(1, Math.min(Number(seconds) || SIGNED_WAIT_DEFAULT_S, SIGNED_WAIT_MAX_S)) * 1000;
  const summary = signedSummary(reason, input);
  const message = fitApprovalEnvelope("approval", {
    from: cfg.peer, session: cfg.session, harness: "claude", id, tool, summary, reason: text(reason, REASON_MAX),
    signed: { input }, expiresAt: deadline, ts: new Date(t0).toISOString(),
  }, undefined, cfg.wire);
  if (!message) throw new Error("The call's input is too large for an approval card");
  const sender = `${cfg.peer}#${cfg.session}`;
  await send(cfg, broadcastTopic(cfg.project), message, { title: `Approve ${tool} for ${sender}: ${summary}`.slice(0, 200), priority: alertPriority(readAlertLevel(), "question", 4), click: deepLink({ project: cfg.project }) });
  const dir = approvalsDir(env);
  let expiresAt = 0;
  const outcome = await waitForOperatorReply<"allow" | "deny">({
    cfg, topic: broadcastTopic(cfg.project), id, deadline, signal, mode: "stream", since: String(Math.floor(t0 / 1000)), stream,
    read: (reply) => {
      // An unverified reply (shared bus token) never decides a signed approval.
      if (!reply.verified) return null;
      const answer = reply.answer.trim();
      if (DENY.test(answer)) return "deny";
      const token = ALLOW_SIGNED.exec(answer)?.[1];
      if (!token) return null;
      const keys = trustedApprovalKeys(env);
      const v = verifyApproval(token, { session: cfg.session, tool, input, requestId: id }, { keys, now: now() });
      if (!v.ok || !savePendingApproval(dir, token, keys, now()).ok) return null;
      expiresAt = v.claims.exp;
      return "allow";
    },
  });
  const decision = outcome.status === "reply" ? outcome.value : null;
  if (decision) sendReceipts(cfg, [(outcome as { messageId: string }).messageId]);
  const end = decision === "allow" ? "allowed" : decision === "deny" ? "denied" : outcome.status;
  if (end !== "skipped") {
    await send(cfg, broadcastTopic(cfg.project), approvalEnd(cfg, id, end, { session: cfg.session }), { title: `ai-collab approval ${end}`, priority: 1, signal: AbortSignal.timeout(END_TIMEOUT_MS) }).catch(() => {});
  }
  if (decision === "allow") return { status: "approved", id, expiresAt, note: "Retry the identical call now: the PreToolUse gate allows it once within 10 minutes." };
  return { status: decision === "deny" ? "denied" : (outcome.status as "timeout" | "skipped" | "cancelled" | "afk-off"), id };
}
