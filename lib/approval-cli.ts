// `ai-collab approval verify|take`: the signed-approval check from a shell, for harnesses without a Claude-shaped hook.
import { readFileSync } from "node:fs";
import { sessionLabel } from "./config.ts";
import { approvalsDir, takeApproval, trustedApprovalKeys, verifyApproval, type Verdict } from "./signed-approval.ts";

type Out = { write: (s: string) => void };

export const APPROVAL_USAGE = `usage: ai-collab approval verify --token <signed:...> --session <id> --tool <name> (--input <json> | --input-file <path>) [--request <id>]
       ai-collab approval take --session <id> --tool <name> (--input <json> | --input-file <path>)
verify checks one token against one call and burns nothing; take finds this session's stored approval for the call and burns it (the gate).
--session takes the 16-hex session label or the harness's raw session id. Exit 0: allowed; 1: refused; 2: usage.`;

function flagValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
}

/** Runs approval verify|take; prints {ok, reason} or {ok, claims} as one JSON line. */
export function approvalCli(args: string[], { env, out, err, now = Date.now() }: { env: NodeJS.ProcessEnv; out: Out; err: Out; now?: number }): number {
  const [sub, ...rest] = args;
  const rawSession = flagValue(rest, "--session");
  const tool = flagValue(rest, "--tool");
  const inputFile = flagValue(rest, "--input-file");
  let inputText = flagValue(rest, "--input");
  if (inputText === undefined && inputFile) {
    try { inputText = readFileSync(inputFile, "utf8"); } catch (error) { err.write(`ai-collab: ${(error as Error).message}\n`); return 2; }
  }
  if ((sub !== "verify" && sub !== "take") || !rawSession || !tool || inputText === undefined) {
    err.write(`${APPROVAL_USAGE}\n`);
    return 2;
  }
  let input: unknown;
  try { input = JSON.parse(inputText); } catch { err.write("ai-collab: --input must be JSON\n"); return 2; }
  const session = /^[a-f0-9]{16}$/.test(rawSession) ? rawSession : sessionLabel(rawSession);
  const keys = trustedApprovalKeys(env);
  let verdict: Verdict;
  if (sub === "verify") {
    const request = flagValue(rest, "--request");
    verdict = verifyApproval(flagValue(rest, "--token"), { session, tool, input, ...(request ? { requestId: request } : {}) }, { keys, now });
  } else {
    verdict = takeApproval(approvalsDir(env), { session, tool, input }, { keys, now });
  }
  out.write(`${JSON.stringify(verdict)}\n`);
  return verdict.ok ? 0 : 1;
}
