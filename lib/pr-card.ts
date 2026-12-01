// The create-PR request card: an agent asks the operator to open this thread's pull request.
// The card is approval-shaped so the phone renders it with the approval affordances, but nothing here
// waits: the operator's tap is executed by the UI server against the host clone (web/server/ui.ts),
// and the agent learns the outcome from the channel. That keeps GitHub credentials off the agent,
// which may run in a sandbox with no remote and no gh.
import { randomBytes } from "node:crypto";
import { fitApprovalEnvelope } from "./approval-card.ts";
import { broadcastTopic } from "./config.ts";
import { alertPriority, readAlertLevel } from "./alerts.ts";
import { deepLink } from "./deep-link.ts";
import { publish, type Cfg } from "./messaging.ts";

/** The tool name the UI server special-cases; a card with it is a PR request, not a permission ask. */
export const PR_TOOL = "create_pr";
const NOTE_MAX = 500;

/** Publish the request to the channel and return its id. The card stays open until the operator acts. */
export async function requestPr(cfg: Cfg, note: string = "", harness: string = ""): Promise<string> {
  const id = randomBytes(6).toString("hex");
  const topic = broadcastTopic(cfg.project);
  const title = "PR request from " + (harness || "agent");
  const message = fitApprovalEnvelope("approval", {
    from: cfg.peer,
    session: cfg.session,
    harness: harness || "other",
    id,
    tool: PR_TOOL,
    summary: String(note).slice(0, NOTE_MAX),
    expiresAt: 0,
    ts: new Date().toISOString(),
  }, undefined, cfg.wire);
  if (!message) throw new Error("create_pr card did not fit the approval envelope");
  await publish(cfg, topic, message, { title, click: deepLink({ project: cfg.project }), priority: alertPriority(readAlertLevel(), "question") });
  return id;
}
