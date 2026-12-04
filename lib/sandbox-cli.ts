/**
 * `ai-collab sandbox ...`: the operator's terminal mirror of the phone card for sandbox change proposals
 * (docs/sandbox-proposals.md). approve and deny apply on this host: they write the two config files and re-apply
 * to live sandboxes, exactly like the UI server's authenticated route; a proposal applies at most once.
 */
import { MANAGED_ENV } from "./agent-guard.ts";
import { onHost } from "./run-terminal.ts";
import {
  applySandboxChange,
  announceChangeDecision,
  denySandboxChange,
  currentConfig,
  findProposal,
  listProposals,
  proposeSandboxChange,
  renderDiff,
  validateChange,
  waitForChangeResult,
  type Proposal,
} from "./sandbox-proposal.ts";
import type { Cfg } from "./messaging.ts";

type Writer = { write: (chunk: string) => void };
type Env = NodeJS.ProcessEnv;
export type SandboxCliDeps = { reapply?: (a: { env: Env; toolsChanged: boolean }) => Promise<{ detail: string }> };

const USAGE = `usage: ai-collab sandbox <propose|pending|approve|deny|status> [...]
  propose --reason "<why>" [--add-host <host[:port]>]... [--remove-host <host[:port]>]...
          [--add-tool <name>]... [--remove-tool <name>]...
                        post the proposal card to the operator; it changes nothing until approved
  pending               list open proposals with the before/after diff of this machine's config
  approve <id>          apply an approved proposal: write the config files, re-apply to live sandboxes
  deny <id> [why]       close a proposal as denied
                        approve and deny need an interactive terminal: an agent session cannot decide
  status <id> [seconds] wait for a proposal's outcome: pending, applied, denied, skipped, failed
Approving applies to every sandbox: ~/.config/ai-collab/sandbox-hosts.json and sandbox-tools.json are one shared config.`;

const HELP_FLAGS = ["--help", "-h"];

type ParsedArgs = { flags: Record<string, string | string[]>; positional: string[]; bad?: string };

/** Flag pairs and repeated flags: --add-host a --add-host b --reason "x" → {add_host: [a, b], reason: "x"}. */
function parseFlags(args: string[]): ParsedArgs {
  const REPEAT = new Set(["add-host", "remove-host", "add-tool", "remove-tool"]);
  const flags: Record<string, string | string[]> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    const key = arg.slice(2);
    const value = args[++i];
    if (value === undefined || value.startsWith("--")) return { flags, positional, bad: `--${key} needs a value` };
    if (REPEAT.has(key)) {
      const prev = flags[key];
      flags[key] = [...(Array.isArray(prev) ? prev : prev ? [prev] : []), value];
    } else flags[key] = value;
  }
  return { flags, positional };
}

async function propose(cfg: Cfg, args: string[], { env, out, err }: { env: Env; out: Writer; err: Writer }): Promise<number> {
  const { flags, positional, bad } = parseFlags(args);
  if (bad || positional.length) { err.write(`ai-collab: sandbox propose: ${bad || "unexpected argument"}\n${USAGE}\n`); return 1; }
  const list = (k: string): string[] | undefined => { const v = flags[k]; return v === undefined ? undefined : ([] as string[]).concat(v); };
  try {
    const result = await proposeSandboxChange(cfg, {
      add_hosts: list("add-host"), remove_hosts: list("remove-host"),
      add_tools: list("add-tool"), remove_tools: list("remove-tool"), reason: flags.reason,
    }, { env, harness: "cli" });
    out.write(`proposed ${result.id} (pending the operator's approval)\n${result.diff}\n`);
    return 0;
  } catch (error) {
    err.write(`ai-collab: sandbox propose: ${(error as Error).message}\n`);
    return 1;
  }
}

/** The diff an operator should judge: the proposal's change against this machine's live config, not the proposer's copy. */
function liveDiff(p: Proposal, env: Env): string {
  const c = (p.change ?? {}) as { add_hosts?: string[]; remove_hosts?: string[]; add_tools?: string[]; remove_tools?: string[] };
  const valid = validateChange({ ...c, reason: "x" });
  if ("error" in valid) return p.diff;
  return renderDiff(valid.change, currentConfig(env));
}

async function pending(cfg: Cfg, { env, out, err }: { env: Env; out: Writer; err: Writer }): Promise<number> {
  const open = (await listProposals(cfg)).filter((p) => p.status === "pending");
  if (!open.length) { out.write("no open sandbox change proposals\n"); return 0; }
  for (const p of open) {
    out.write(`${p.id}  from ${p.sender}  ${new Date(p.askedAt).toISOString()}\n  reason: ${p.reason}\n${liveDiff(p, env).split("\n").map((l) => `  ${l}`).join("\n")}\n\n`);
  }
  out.write(`approve with: ai-collab sandbox approve <id>; deny with: ai-collab sandbox deny <id>\n`);
  return 0;
}

async function approve(cfg: Cfg, args: string[], { env, out, err, deps }: { env: Env; out: Writer; err: Writer; deps: SandboxCliDeps }): Promise<number> {
  const [id] = args;
  if (!id) { err.write("ai-collab: usage: sandbox approve <id>\n"); return 1; }
  const found = await findProposal(cfg, id);
  if (!found) { err.write(`ai-collab: sandbox approve: no proposal ${id} on the project channel\n`); return 1; }
  if (found.status !== "pending") { err.write(`ai-collab: sandbox approve: already ${found.status}${found.why ? `: ${found.why}` : ""}\n`); return 1; }
  const result = await applySandboxChange({ stateDir: cfg.stateDir, project: cfg.project, id, change: found.change, by: cfg.peer, env, reapply: deps.reapply });
  if (result.status === "applied") {
    out.write(`applied ${id}: ${result.detail}\n`);
    await announceChangeDecision(cfg, { id, session: found.session || undefined, reason: "allowed", detail: result.detail });
    return 0;
  }
  const why = "why" in result ? result.why : "already decided";
  err.write(`ai-collab: sandbox approve: ${why}\n`);
  if (result.status === "failed") await announceChangeDecision(cfg, { id, reason: "cancelled", detail: why });
  return 1;
}

async function deny(cfg: Cfg, args: string[], { env, out, err }: { env: Env; out: Writer; err: Writer }): Promise<number> {
  const [id, ...why] = args;
  if (!id) { err.write("ai-collab: usage: sandbox deny <id> [why]\n"); return 1; }
  const found = await findProposal(cfg, id);
  if (!found) { err.write(`ai-collab: sandbox deny: no proposal ${id} on the project channel\n`); return 1; }
  if (found.status !== "pending") { err.write(`ai-collab: sandbox deny: already ${found.status}\n`); return 1; }
  const result = denySandboxChange({ stateDir: cfg.stateDir, project: cfg.project, id, by: cfg.peer, why: why.join(" ") });
  if (result.status !== "denied") { err.write(`ai-collab: sandbox deny: ${"why" in result ? result.why : "already decided"}\n`); return 1; }
  out.write(`denied ${id}\n`);
  await announceChangeDecision(cfg, { id, reason: "denied", detail: why.join(" ") || "denied from the terminal" });
  return 0;
}

async function status(cfg: Cfg, args: string[], { out, err }: { env: Env; out: Writer; err: Writer }): Promise<number> {
  const [id, secs] = args;
  if (!id) { err.write("ai-collab: usage: sandbox status <id> [seconds]\n"); return 1; }
  const seconds = secs === undefined ? 25 : Number(secs);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 45) { err.write("ai-collab: seconds must be 0 to 45\n"); return 1; }
  const result = await waitForChangeResult(cfg, id, { seconds });
  out.write(`${result.id}\t${result.status}${result.why ? `\t${result.why}` : ""}\n`);
  return result.status === "pending" ? 2 : result.status === "applied" ? 0 : 1;
}

/**
 * Whether this process may decide a proposal from the terminal. An agent that has a host shell (a folder
 * place) still carries MANAGED_ENV, and a piped stdin means nobody is typing; either way the decision
 * belongs to the UI or to a human at a keyboard. docs/sandbox-proposals.md.
 */
function decideRefused(env: Env, stdin: { isTTY?: boolean }): boolean {
  return env[MANAGED_ENV] === "1" || stdin.isTTY !== true;
}

export async function sandboxCli(argv: string[], { env, cfg, out, err, deps = {}, stdin = process.stdin }: {
  env: Env; cfg: Cfg; out: Writer; err: Writer; deps?: SandboxCliDeps; stdin?: { isTTY?: boolean };
}): Promise<number> {
  const [sub = "help", ...rest] = argv;
  if (sub === "help" || HELP_FLAGS.includes(sub)) { out.write(`${USAGE}\n`); return 0; }
  if (!cfg.enabled) { err.write(`ai-collab: disabled: ${cfg.reason}\n`); return 2; }
  if (sub === "propose") return propose(cfg, rest, { env, out, err });
  if (sub === "pending") return pending(cfg, { env, out, err });
  if (sub === "status") return status(cfg, rest, { env, out, err });
  if (!onHost(env)) { err.write("ai-collab: sandbox approve/deny run on the host, not in a sandbox\n"); return 1; }
  if (decideRefused(env, stdin)) { err.write("ai-collab: sandbox approve/deny: approve from the UI or an interactive terminal\n"); return 1; }
  if (sub === "approve") return approve(cfg, rest, { env, out, err, deps });
  if (sub === "deny") return deny(cfg, rest, { env, out, err });
  err.write(`ai-collab: sandbox: unknown command "${sub}"\n${USAGE}\n`);
  return 1;
}
