/**
 * Sandbox change proposals: an agent proposes egress hosts and copied tools, the operator approves on a phone card
 * or from a terminal, and only an approval writes ~/.config/temmo/sandbox-hosts.json and sandbox-tools.json
 * and re-applies the change to live sandboxes (docs/sandbox-proposals.md).
 * The card is approval-shaped on the wire (tool "sandbox_change", the lib/approvals.ts envelope) but no hook reads it
 * and nothing here reads a bus reply: a `reply <id> allow` on the broadcast topic is forgeable by any bus client,
 * exactly like an unverified ask_question answer (lib/operator-token.ts stamps only UI posts). The only paths to applySandboxChange
 * are the UI server's authenticated approve route (web/server/ui.ts, GitHub sign-in + same-origin, like
 * lib/run-terminal.ts's decideRun) and the operator's own terminal (lib/sandbox-cli.ts).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fitApprovalEnvelope } from "./approval-card.ts";
import { parseWireEnvelope } from "./agui.ts";
import { COMMON_TOOLS, readSandboxTools, resolveToolOnPath, uploadToolchain, writeSandboxTools } from "./sandbox-tools.ts";
import { formatHostSpec, parseHostSpec, readSandboxHosts, writeSandboxHosts, type SandboxHost } from "./sandbox-hosts.ts";
import { labelsOf, listAllSandboxes } from "./sandbox.ts";
import { labelValue } from "./names.ts";
import { stripControl } from "./format.ts";
import { approvalEnd } from "./operator.ts";
import { broadcastTopic } from "./config.ts";
import { pollCached, publish, sendMessage, type Cfg, type TransportEvent } from "./messaging.ts";
import { runnerRequest, runnerSocket } from "./runner-request.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- proposal envelopes are untrusted JSON read field by field
type Json = any;
type Env = NodeJS.ProcessEnv;

/** The approval card's tool name; the UI server intercepts this tool in its authenticated approve route. */
export const SANDBOX_CHANGE_TOOL = "sandbox_change";
export const PROPOSAL_ID = /^[a-f0-9]{12}$/;
const REASON_MAX = 500;
const LIST_MAX = 20;
const DIFF_MAX = 4000;
// The card shows its summary cut at 300 characters; the delta leads and stays under this so the operator always sees all of it.
const DELTA_MAX = 200;
const HISTORY_TAIL_BYTES = 1024 * 1024;
// approval-end reasons mapped to what the proposing agent sees.
const END_STATUS = { allowed: "applied", denied: "denied", skipped: "skipped", cancelled: "failed" } as const satisfies Record<string, Proposal["status"]>;
function endStatus(reason: string): Proposal["status"] {
  return reason in END_STATUS ? END_STATUS[reason as keyof typeof END_STATUS] : "failed";
}

export type SandboxChange = { addHosts: SandboxHost[]; removeHosts: SandboxHost[]; addTools: string[]; removeTools: string[] };
export type Proposal = {
  id: string; sender: string; session: string; reason: string; change: Json; diff: string; askedAt: number;
  status: "pending" | "applied" | "denied" | "skipped" | "failed"; why?: string; duplicate?: true;
};
export type ApplyOutcome = { status: "applied"; detail: string } | { status: "failed"; why: string } | { status: "already"; why: string };
export type ReapplyReport = { detail: string };

/** Wire form of a change: host specs and tool names, as the card shows and apply re-validates them. */
type WireChange = { add_hosts: string[]; remove_hosts: string[]; add_tools: string[]; remove_tools: string[] };

function stringList(value: unknown, label: string): string[] | { error: string } {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > LIST_MAX || !value.every((v) => typeof v === "string")) {
    return { error: `${label} must be an array of at most ${LIST_MAX} strings` };
  }
  return value.map((v) => v.trim()).filter(Boolean);
}

function hostList(value: unknown, label: string): SandboxHost[] | { error: string } {
  const raw = stringList(value, label);
  if ("error" in raw) return raw;
  const byKey = new Map<string, SandboxHost>();
  for (const spec of raw) {
    const one = parseHostSpec(spec);
    if ("error" in one) return { error: one.error };
    byKey.set(`${one.host}:${one.port}`, one);
  }
  return [...byKey.values()];
}

function toolList(value: unknown, label: string): string[] | { error: string } {
  const raw = stringList(value, label);
  if ("error" in raw) return raw;
  const names = [...new Set(raw)];
  for (const name of names) {
    if (!/^[a-z0-9][a-z0-9._+-]{0,63}$/.test(name)) return { error: `"${name}" is not a tool name (lowercase letters, digits, . _ + -)` };
  }
  return names.sort();
}

/**
 * Validate one proposal's fields: at least one change, hosts as host[:port], tools as PATH binary names that are
 * not already in every sandbox, and nothing both added and removed. Returns the normalized change and reason.
 */
export function validateChange(args: { add_hosts?: unknown; remove_hosts?: unknown; add_tools?: unknown; remove_tools?: unknown; reason?: unknown }): { change: SandboxChange; reason: string } | { error: string } {
  const reason = typeof args.reason === "string" ? stripControl(args.reason).trim() : "";
  if (!reason || reason.length > REASON_MAX) return { error: `reason must be 1 to ${REASON_MAX} printable characters` };
  const addHosts = hostList(args.add_hosts, "add_hosts");
  if ("error" in addHosts) return addHosts;
  const removeHosts = hostList(args.remove_hosts, "remove_hosts");
  if ("error" in removeHosts) return removeHosts;
  const addTools = toolList(args.add_tools, "add_tools");
  if ("error" in addTools) return addTools;
  const removeTools = toolList(args.remove_tools, "remove_tools");
  if ("error" in removeTools) return removeTools;
  const hostKey = (h: SandboxHost) => `${h.host}:${h.port}`;
  const both = (a: Set<string>, b: Set<string>) => [...a].filter((k) => b.has(k));
  if (both(new Set(addHosts.map(hostKey)), new Set(removeHosts.map(hostKey))).length) return { error: "a host cannot be added and removed in one proposal" };
  if (both(new Set(addTools), new Set(removeTools)).length) return { error: "a tool cannot be added and removed in one proposal" };
  const shadowed = addTools.filter((n) => (COMMON_TOOLS as readonly string[]).includes(n));
  if (shadowed.length) return { error: `${shadowed.join(", ")} is in every sandbox already; it does not need a proposal` };
  if (!addHosts.length && !removeHosts.length && !addTools.length && !removeTools.length) {
    return { error: "give at least one of add_hosts, remove_hosts, add_tools, remove_tools" };
  }
  const change = { addHosts, removeHosts, addTools, removeTools };
  if (changeDelta(change).length > DELTA_MAX) return { error: `the change must fit ${DELTA_MAX} characters on the card; split it into smaller proposals` };
  return { change, reason };
}

function wireOf(change: SandboxChange): WireChange {
  return {
    add_hosts: change.addHosts.map(formatHostSpec),
    remove_hosts: change.removeHosts.map(formatHostSpec),
    add_tools: change.addTools,
    remove_tools: change.removeTools,
  };
}

/** The current personal config as display lists: host specs and tool names, from this process's config dir. */
type ConfigLists = { hosts: string[]; tools: string[] };
export function currentConfig(env: Env = process.env): ConfigLists {
  return { hosts: readSandboxHosts(env).map(formatHostSpec), tools: readSandboxTools(env) };
}

/** The before/after text the card and the CLI show: kept lines plain, removals "-", additions "+". */
export function renderDiff(change: SandboxChange, before: ConfigLists): string {
  const apply = (list: string[], remove: string[], add: string[]) =>
    [...new Set([...list.filter((x) => !remove.includes(x)), ...add])].sort();
  const section = (title: string, pre: string[], post: string[]) => {
    const kept = pre.filter((x) => post.includes(x));
    const removed = pre.filter((x) => !post.includes(x));
    const added = post.filter((x) => !pre.includes(x));
    if (!removed.length && !added.length) return `${title}:\n  (unchanged: ${pre.join(", ") || "none"})`;
    return [`${title}:`, ...kept.map((x) => `  ${x}`), ...removed.map((x) => `- ${x}`), ...added.map((x) => `+ ${x}`)].join("\n");
  };
  const hosts = apply(before.hosts, change.removeHosts.map(formatHostSpec), change.addHosts.map(formatHostSpec));
  const tools = apply(before.tools, change.removeTools, change.addTools);
  return [section("hosts", before.hosts, hosts), section("tools", before.tools, tools)].join("\n").slice(0, DIFF_MAX);
}

function changeDelta(change: SandboxChange): string {
  const parts: string[] = [];
  if (change.addHosts.length) parts.push(`hosts +${change.addHosts.map(formatHostSpec).join(",")}`);
  if (change.removeHosts.length) parts.push(`hosts -${change.removeHosts.map(formatHostSpec).join(",")}`);
  if (change.addTools.length) parts.push(`tools +${change.addTools.join(",")}`);
  if (change.removeTools.length) parts.push(`tools -${change.removeTools.join(",")}`);
  return parts.join("; ");
}

/** One line for the card summary: the whole delta first, then the reason. */
export function changeSummary(change: SandboxChange, reason: string): string {
  return `${changeDelta(change)} | ${reason}`.slice(0, 300);
}

/**
 * The summary a card shows, derived from the envelope's change and reason rather than its own summary field, so
 * the operator approves exactly what applySandboxChange writes. null when the change does not validate.
 */
export function sandboxCardSummary(change: unknown, reason: unknown): string | null {
  const raw = (change && typeof change === "object" ? change : {}) as Partial<WireChange>;
  const valid = validateChange({ add_hosts: raw.add_hosts, remove_hosts: raw.remove_hosts, add_tools: raw.add_tools, remove_tools: raw.remove_tools, reason });
  return "error" in valid ? null : changeSummary(valid.change, valid.reason);
}

/**
 * Post the proposal as an approval card and return its pending id. The diff is computed from the config this
 * process can read: on the host that is the real one; from a sandbox the before lists are empty, and the CLI's
 * `sandbox pending` recomputes them from the host config before the operator decides.
 */
export async function proposeSandboxChange(
  cfg: Cfg,
  args: { add_hosts?: unknown; remove_hosts?: unknown; add_tools?: unknown; remove_tools?: unknown; reason?: unknown },
  { env = process.env, harness = "other" }: { env?: Env; harness?: string } = {},
): Promise<{ id: string; status: "pending"; change: WireChange; reason: string; diff: string }> {
  const valid = validateChange(args);
  if ("error" in valid) throw new Error(valid.error);
  const { change, reason } = valid;
  const diff = renderDiff(change, currentConfig(env));
  const id = randomBytes(6).toString("hex");
  const message = fitApprovalEnvelope("approval", {
    from: cfg.peer, ...(cfg.session ? { session: cfg.session } : {}), harness,
    id, tool: SANDBOX_CHANGE_TOOL, summary: changeSummary(change, reason), expiresAt: 0,
    reason, change: wireOf(change), diff, ts: new Date().toISOString(),
  }, undefined, cfg.wire);
  if (!message) throw new Error("the proposal is over the wire limit");
  const sender = cfg.session ? `${cfg.peer}#${cfg.session}` : cfg.peer;
  await publish(cfg, broadcastTopic(cfg.project), message, {
    title: `Sandbox change from ${sender}: ${reason}`.slice(0, 200), priority: 4,
  });
  return { id, status: "pending", change: wireOf(change), reason, diff };
}

/** The proposals on the project's broadcast topic, newest first, with each card's close state. */
export async function listProposals(cfg: Cfg, { poll = pollCached }: { poll?: typeof pollCached } = {}): Promise<Proposal[]> {
  const events = await poll(cfg, broadcastTopic(cfg.project), "all", undefined, { tailBytes: HISTORY_TAIL_BYTES });
  const out = new Map<string, Proposal>();
  const ended = new Set<string>();
  const cards = new Map<string, number>();
  for (const ev of events) {
    const e = parseWireEnvelope(ev.message);
    if ((e?.kind === "approval" || e?.kind === "approval-view") && typeof e.id === "string") cards.set(e.id, (cards.get(e.id) ?? 0) + 1);
    if (e?.kind === "approval" && e.tool === SANDBOX_CHANGE_TOOL && PROPOSAL_ID.test(String(e.id))) {
      const change = e.change && typeof e.change === "object" ? e.change : {};
      out.set(e.id, {
        id: e.id,
        sender: typeof e.session === "string" && e.session ? `${e.from}#${e.session}` : String(e.from),
        session: typeof e.session === "string" ? e.session : "",
        reason: stripControl(String(e.reason ?? "")).slice(0, REASON_MAX),
        change,
        diff: String(e.diff ?? "").slice(0, DIFF_MAX),
        askedAt: Date.parse(String(e.ts ?? "")) || ev.time * 1000,
        status: "pending",
      });
    } else if (e?.kind === "approval-end" && PROPOSAL_ID.test(String(e.id)) && !ended.has(e.id)) {
      ended.add(e.id);
      const p = out.get(e.id);
      if (p) {
        p.status = endStatus(String(e.reason));
        if (typeof e.why === "string") p.why = stripControl(e.why).slice(0, 500);
      }
    }
  }
  // A second card under the same id could swap the change after the operator read it; such a proposal never applies.
  for (const p of out.values()) {
    if ((cards.get(p.id) ?? 0) > 1) Object.assign(p, { status: "failed", why: "two cards share this proposal id; propose again", duplicate: true });
  }
  return [...out.values()].sort((a, b) => b.askedAt - a.askedAt);
}

export async function findProposal(cfg: Cfg, id: string, opts: { poll?: typeof pollCached } = {}): Promise<Proposal | null> {
  if (!PROPOSAL_ID.test(String(id))) return null;
  return (await listProposals(cfg, opts)).find((p) => p.id === id) ?? null;
}

/** Poll for the operator's decision on a proposal until the deadline; pending when it passes first. */
export async function waitForChangeResult(
  cfg: Cfg, id: unknown, { seconds = 25, signal, poll }: { seconds?: number; signal?: AbortSignal; poll?: typeof pollCached } = {},
): Promise<{ id: string; status: Proposal["status"] | "pending"; why?: string }> {
  if (!PROPOSAL_ID.test(String(id))) throw new Error("Invalid proposal ID");
  const deadline = Date.now() + Math.max(0, Math.min(45, seconds)) * 1000;
  for (;;) {
    const found = await findProposal(cfg, String(id), { poll }).catch(() => null);
    if (found && found.status !== "pending") return { id: String(id), status: found.status, ...(found.why ? { why: found.why } : {}) };
    if (Date.now() >= deadline || signal?.aborted) return { id: String(id), status: "pending" };
    await delay(1000, undefined, { signal }).catch(() => undefined);
    if (signal?.aborted) return { id: String(id), status: "pending" };
  }
}

// The one-shot claim: like lib/run-terminal.ts's decision.json, O_EXCL makes a proposal apply exactly once,
// across the UI server and any terminal on this machine.
const claimDir = (stateDir: string, project: string, id: string) => join(stateDir, project, "sandbox-changes", id);

export function claimChange(stateDir: string, project: string, id: string, record: Record<string, unknown>): boolean {
  try {
    mkdirSync(claimDir(stateDir, project, id), { recursive: true, mode: 0o700 });
    writeFileSync(join(claimDir(stateDir, project, id), "decision.json"), `${JSON.stringify(record)}\n`, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Apply an approved change: claim it once, re-validate the (untrusted) change, resolve every added tool on the
 * host PATH, write both config files, then re-apply to live sandboxes. Host-only: callers are the UI server's
 * authenticated route and the operator's CLI; nothing here reads the bus.
 */
export async function applySandboxChange({ stateDir, project, id, change, by = "operator", env = process.env, reapply = reapplyLive }: {
  stateDir: string; project: string; id: string; change: unknown; by?: string; env?: Env;
  reapply?: (a: { env: Env; toolsChanged: boolean }) => Promise<ReapplyReport>;
}): Promise<ApplyOutcome> {
  if (!PROPOSAL_ID.test(String(id))) return { status: "failed", why: "invalid proposal id" };
  if (!claimChange(stateDir, project, id, { decision: "apply", by, at: Date.now() })) {
    return { status: "already", why: "this proposal was already decided" };
  }
  const raw = (change ?? {}) as WireChange;
  const valid = validateChange({
    add_hosts: raw.add_hosts, remove_hosts: raw.remove_hosts, add_tools: raw.add_tools, remove_tools: raw.remove_tools,
    reason: "applied",
  });
  if ("error" in valid) return { status: "failed", why: valid.error };
  const { change: c } = valid;
  const missing = c.addTools.filter((name) => !resolveToolOnPath(name, env));
  if (missing.length) return { status: "failed", why: `not on the host PATH: ${missing.join(", ")}` };

  const dropHost = new Set(c.removeHosts.map((h) => `${h.host}:${h.port}`));
  const hosts = [...readSandboxHosts(env).filter((h) => !dropHost.has(`${h.host}:${h.port}`)), ...c.addHosts];
  writeSandboxHosts(hosts, env);
  const dropTool = new Set(c.removeTools);
  const tools = [...readSandboxTools(env).filter((n) => !dropTool.has(n)), ...c.addTools];
  writeSandboxTools(tools, env);

  const parts: string[] = [];
  if (c.addHosts.length || c.removeHosts.length) {
    parts.push(`hosts +${c.addHosts.map(formatHostSpec).join(",") || "-"} -${c.removeHosts.map(formatHostSpec).join(",") || "-"}`);
  }
  const toolsChanged = c.addTools.length + c.removeTools.length > 0;
  if (toolsChanged) parts.push(`tools +${c.addTools.join(",") || "-"} -${c.removeTools.join(",") || "-"}`);
  const live = await reapply({ env, toolsChanged }).catch((error: Error) => ({ detail: `live re-apply failed: ${error.message}` }));
  parts.push(live.detail);
  return { status: "applied", detail: parts.join("; ") };
}

/** Close a proposal as denied; one-shot like apply. */
export function denySandboxChange({ stateDir, project, id, by = "operator", why = "" }: {
  stateDir: string; project: string; id: string; by?: string; why?: string;
}): { status: "denied" } | { status: "already"; why: string } {
  if (!PROPOSAL_ID.test(String(id))) return { status: "already", why: "invalid proposal id" };
  if (!claimChange(stateDir, project, id, { decision: "deny", by, why, at: Date.now() })) {
    return { status: "already", why: "this proposal was already decided" };
  }
  return { status: "denied" };
}

/**
 * Re-apply the just-written config to the live sandboxes: the toolchain re-uploads where the mark changed, and the
 * runner rebuilds each harness's policy (its adapters own policy shape). A missing runner or openshell is reported,
 * never fatal: new and reused sandboxes get the config anyway, and a runner start refreshes idle ones.
 */
export async function reapplyLive({ env = process.env, toolsChanged = false }: { env?: Env; toolsChanged?: boolean } = {}): Promise<ReapplyReport> {
  const notes: string[] = [];
  if (toolsChanged) {
    const { refreshed, failed } = await uploadToolchainForAll({ env });
    notes.push(refreshed.length || failed.length
      ? `tools re-uploaded to ${refreshed.length} sandbox(es)${failed.length ? `; failed: ${failed.join(", ")}` : ""}`
      : "tools: no live sandbox needed the new set");
  }
  try {
    const { status, body } = await runnerRequest("POST", "/v1/sandbox/reapply-policies", {}, { socket: runnerSocket(env) });
    if (status === 200) notes.push("policy refreshed on live sandboxes");
    else notes.push(`policy refresh refused: ${body?.error || `status ${status}`}`);
  } catch {
    notes.push("policy refresh deferred: the runner is not reachable; live sandboxes get it at the next runner or session start");
  }
  return { detail: notes.join("; ") || "no live sandboxes" };
}

/** The toolchain re-upload half of reapplyLive, over every managed sandbox but run_code's. uploadToolchain is mark-gated: an unchanged set uploads nothing. */
async function uploadToolchainForAll({ env, openshell = env.TEMMO_OPENSHELL_BIN || "openshell" }: { env: Env; openshell?: string }): Promise<{ refreshed: string[]; failed: string[] }> {
  const refreshed: string[] = [];
  const failed: string[] = [];
  for (const name of await managedSandboxNames({ env, openshell })) {
    try {
      await uploadToolchain({ openshell, env, sandbox: name, label: name, log: () => {} });
      refreshed.push(name);
    } catch {
      failed.push(name);
    }
  }
  return { refreshed, failed };
}

/** Managed sandbox names on the gateway, run_code's read sandboxes excluded (their policy names no personal hosts). */
export async function managedSandboxNames({ env = process.env, openshell = env.TEMMO_OPENSHELL_BIN || "openshell" }: { env?: Env; openshell?: string } = {}): Promise<string[]> {
  const list = await listAllSandboxes({ openshell, env });
  if (list.code !== 0) return [];
  return list.records.flatMap((s) => {
    const labels = labelsOf(s);
    return labelValue(labels, "managed") === "true" && labelValue(labels, "kind") !== "code" && typeof s?.name === "string" ? [s.name] : [];
  });
}

/**
 * Close the card and tell the channel what happened, so the proposing agent can read the outcome with
 * channel_history (the request_pr pattern). cfg must be an operator-peer config for system=true.
 */
export async function announceChangeDecision(cfg: Cfg, { id, session, reason, detail, system = false, onPublished }: {
  id: string; session?: string; reason: string; detail?: string; system?: boolean; onPublished?: (ev: TransportEvent) => void;
}): Promise<void> {
  const topic = broadcastTopic(cfg.project);
  await publish(cfg, topic, approvalEnd(cfg, id, reason, { ...(session ? { session } : {}), ...(detail ? { why: detail.slice(0, 500) } : {}) }),
    { title: "temmo sandbox change", priority: 1, ...(onPublished ? { onPublished } : {}) }).catch(() => {});
  const verb = reason === "allowed" ? "applied" : reason === "denied" ? "denied" : reason;
  await sendMessage(cfg, "all", `sandbox change ${id} ${verb}${detail ? `: ${detail.slice(0, 400)}` : ""}`,
    { ...(system ? { system: true } : {}), ...(onPublished ? { onPublished } : {}) }).catch(() => {});
}
