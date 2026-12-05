// Refuses to run an agent harness with its approvals or sandbox off on the host; inside an OpenShell sandbox that is the boundary.
import { basename } from "node:path";
import { harnessOfBinary } from "./harness.ts";

/** Set to "1" to let one process run an unsandboxed agent harness with approvals off on the host. */
export const ALLOW_HOST_AGENT_ENV = "TEMMO_ALLOW_HOST_AGENT";
/** "1" marks a process as part of a session temmo started (team, pattern, builder or spawned agent). */
export const MANAGED_ENV = "TEMMO_MANAGED";
export const SHELL_START_DENIED = "Starting a harness from the shell is off in sessions temmo starts. Use the temmo spawn_agent tool "
  + "(or `temmo spawn`); the child reports back to you by message.";
// Flags that turn a harness's approvals or own sandbox off, per harness (each CLI's --help, 2026-11-22).
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime harness name
const UNSAFE_FLAGS: Record<string, string[]> = {
  cursor: ["--force", "-f", "--yolo"],
  claude: ["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions"],
  codex: ["--dangerously-bypass-approvals-and-sandbox", "--yolo", "--full-auto"],
  opencode: ["--auto", "--dangerously-skip-permissions"],
};
// Flag-value pairs that do the same: [flag, value].
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime harness name
const UNSAFE_VALUES: Record<string, Array<[string, string]>> = {
  cursor: [["--sandbox", "disabled"]],
  claude: [["--permission-mode", "bypassPermissions"]],
  codex: [["--sandbox", "danger-full-access"], ["-s", "danger-full-access"]],
  opencode: [],
};
// Codex's hook-trust flag only lets plugin hooks run (lib/harness.ts CODEX_HOOK_TRUST); approvals stay on.
const SAFE_DANGEROUS = new Set(["--dangerously-bypass-hook-trust"]);

export interface HostAgentOptions {
  sandboxed?: boolean;
  env?: NodeJS.ProcessEnv;
}

/** The harness an argv runs (by its binary's name), or "" for any other program. */
export function agentHarness(argv: unknown): string {
  return Array.isArray(argv) && typeof argv[0] === "string" ? harnessOfBinary(basename(argv[0])) || "" : "";
}

/** The flags in a harness argv that turn its approvals or sandbox off; [] for a safe argv or a non-harness program. */
export function unsafeAgentFlags(argv: unknown): string[] {
  const harness = agentHarness(argv);
  if (!harness) return [];
  const args = (argv as unknown[]).slice(1).filter((arg): arg is string => typeof arg === "string");
  const found: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const [flag, joined] = args[i].includes("=") ? [args[i].slice(0, args[i].indexOf("=")), args[i].slice(args[i].indexOf("=") + 1)] : [args[i], undefined];
    if (UNSAFE_FLAGS[harness].includes(flag) && joined === undefined) found.push(flag);
    else if (flag.startsWith("--dangerously-") && !SAFE_DANGEROUS.has(flag)) found.push(flag);
    const value = joined ?? args[i + 1];
    if (UNSAFE_VALUES[harness].some(([f, v]) => f === flag && v === value)) found.push(`${flag} ${value}`);
  }
  return found;
}

/**
 * Why argv may not run here, or "" when it may: a harness with approvals off runs only inside a sandbox, unless
 * TEMMO_ALLOW_HOST_AGENT=1 is set in the caller's environment.
 */
export function hostAgentRefusal(argv: unknown, { sandboxed = false, env = process.env }: HostAgentOptions = {}): string {
  if (sandboxed || env[ALLOW_HOST_AGENT_ENV] === "1") return "";
  const flags = unsafeAgentFlags(argv);
  if (!flags.length) return "";
  return `refused to run ${agentHarness(argv)} with ${flags.join(", ")} on the host: run it in an OpenShell sandbox (schedules.json "sandbox": true, place "openshell") or set ${ALLOW_HOST_AGENT_ENV}=1`;
}

/** Throws an Error with code "EHOSTAGENT" when hostAgentRefusal refuses argv. */
export function assertHostAgent(argv: unknown, options?: HostAgentOptions): void {
  const refusal = hostAgentRefusal(argv, options);
  if (refusal) throw Object.assign(new Error(refusal), { code: "EHOSTAGENT" });
}

export const SERVICE_CONTROL_DENIED = "Agent sessions temmo runs may not restart, stop or kill temmo-bus, temmo-ui or temmo-runner, or run `temmo deploy`: "
  + "it ends every running agent's turn. Push your branch and ask your parent or the operator to land it; auto-deploy restarts the services once no turn is in flight.";
// systemctl verbs that stop, restart or disable a unit.
const STOP_VERBS = new Set(["restart", "stop", "kill", "try-restart", "reload-or-restart", "try-reload-or-restart", "force-reload", "condrestart", "disable", "mask", "isolate"]);
// The bus, UI and runner units under the new or old name, or a glob starting with either name.
const SERVICE_UNIT = /^(?:temmo|ai-collab)(?:-(?:bus|ui|runner)(?:\.service)?|[-\w]*[*?[].*)$/;
const TEMMO_CLI = /^(?:temmo|ai-collab|temmo\.m?js)$/;

/** Whether a session's env marks it as an agent the runner or a builder started rather than the operator's own shell. */
export function agentSessionEnv(env: NodeJS.ProcessEnv): boolean {
  return env[MANAGED_ENV] === "1" || Boolean(env.TEMMO_OWNED) || Boolean(env.TEMMO_BUILDER);
}

/** Whether one shell simple command restarts, stops or kills a temmo service, or runs `temmo deploy` (help aside). */
export function serviceControlWords(words: string[]): boolean {
  const plain = words.map((w) => w.replace(/^["'(]+|["');]+$/g, "")).filter(Boolean);
  const ctl = plain.findIndex((w) => basename(w) === "systemctl");
  if (ctl >= 0) {
    const rest = plain.slice(ctl + 1);
    if (rest.some((w) => STOP_VERBS.has(w)) && rest.some((w) => SERVICE_UNIT.test(w))) return true;
  }
  if (plain.some((w) => w === "pkill" || w === "killall") && plain.some((w) => /temmo|ai-collab/.test(w))) return true;
  const cli = plain.findIndex((w) => TEMMO_CLI.test(basename(w)));
  return cli >= 0 && plain[cli + 1] === "deploy" && !plain.slice(cli + 2).some((w) => w === "--help" || w === "-h" || w === "help");
}

/** Why this process may not run `temmo deploy` (SERVICE_CONTROL_DENIED in an agent session), or "" for the operator. */
export function serviceControlRefusal(env: NodeJS.ProcessEnv = process.env): string {
  return agentSessionEnv(env) ? SERVICE_CONTROL_DENIED : "";
}

/** Why a managed session may not run this harness argv (SHELL_START_DENIED), or "" for a non-harness argv or an operator session. */
export function managedShellStartRefusal(argv: unknown, env: NodeJS.ProcessEnv = process.env): string {
  return agentHarness(argv) && env[MANAGED_ENV] === "1" ? SHELL_START_DENIED : "";
}
