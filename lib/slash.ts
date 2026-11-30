/**
 * Runs a slash command the phone sent to a session. Support comes from web/lib/slash-commands.js; compact reuses the
 * caller's compaction control. OpenCode commands go to its service API; other harnesses report unsupported.
 * Every command passes the same session checks as compaction (lib/sessions/control.ts): a native session ID, an absolute
 * workspace, and a registry ID that matches the session label.
 */
import { isAbsolute } from "node:path";
import { sessionLabel } from "./config.ts";
import { nativeSessionId } from "./sessions/control.ts";
import { opencodeRequest } from "./opencode-api.ts";
import { commandSupport } from "../web/lib/slash-commands.js";
import { CLAUDE_CLI_MODES, RUNNER_PERMISSION_MODES } from "../web/lib/permission-modes.js";
import { ALLOW_HOST_AGENT_ENV } from "./agent-guard.ts";
import { claudePermissionError } from "./harness.ts";
import { bypassRefusal } from "./sessions/launch.ts";

/** A slash command's result; status is succeeded, failed, pending or unsupported. */
export type SlashResult = { status: string; detail: string };
/** The registry session a command targets. */
export type SlashPeer = { harness: string; sessionId: string; cwd?: unknown; id?: unknown; sandbox?: unknown; place?: unknown };
type OpencodeRequest = (method: string, path: string, opts: { body: unknown; env?: NodeJS.ProcessEnv }) => Promise<{ ok: boolean; error?: string }>;
export type SlashDeps = {
  compact?: (peer: SlashPeer) => Promise<SlashResult>;
  opencode?: OpencodeRequest;
  setPermission?: (peer: SlashPeer, mode: string) => Promise<string | { live: string }>;
  setMode?: (peer: SlashPeer, mode: string) => Promise<{ permissionMode: string }>;
  setModel?: (peer: SlashPeer, model: string) => Promise<{ model?: string }>;
  askTeamPermission?: (team: string, mode: string) => SlashResult;
};

// The values /permission takes: the runner's modes and auto-afk; Claude's names map onto runner modes.
const PERMISSION_VALUES = [...RUNNER_PERMISSION_MODES.claude, "auto-afk"];

const NEEDS_MODEL: SlashResult = { status: "failed", detail: "Give a model as provider/model, for example /model anthropic/claude-sonnet." };
// Claude's provider prefix: /model anthropic/sonnet names the same model as /model sonnet.
const CLAUDE_PROVIDER = "anthropic/";
// Compact takes no instructions: no harness here has a verified channel for them.
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by the session's runtime harness
const COMPACT_ARGS: Record<string, string | undefined> = {
  claude: "Claude's compaction through the Agent SDK takes no instructions here.",
  codex: "thread/compact/start takes only a thread id (app-server schema), so it takes no instructions.",
  opencode: "The session.compact request body is not verified, so it takes no instructions.",
};

/** The {providerID, modelID} pair from "provider/model", or null when either part is missing. */
export function modelRef(args: string): { providerID: string; modelID: string } | null {
  const slash = args.indexOf("/");
  if (slash <= 0 || slash === args.length - 1) return null;
  return { providerID: args.slice(0, slash), modelID: args.slice(slash + 1) };
}

// The checks lib/sessions/control.ts makes before any compaction, applied to every command.
function verifiedSession(peer: SlashPeer): boolean {
  return nativeSessionId(peer.harness, peer.sessionId) && typeof peer.cwd === "string" && isAbsolute(peer.cwd) &&
    typeof peer.id === "string" && peer.id.endsWith("#" + sessionLabel(peer.sessionId));
}

// A permission mode argument: one of the Claude values, refused when bypassPermissions has no OpenShell or host allowance.
function permissionArg(value: unknown, { sandboxed = false }: { sandboxed?: boolean } = {}): { error: string; mode?: undefined } | { mode: string; error?: undefined } {
  const mode = String(value ?? "").trim();
  if (!mode) return { error: "Give a permission mode, for example /permission default." };
  const error = claudePermissionError(mode);
  if (error) return { error };
  const refusal = bypassRefusal(mode, { sandboxed });
  return refusal ? { error: refusal } : { mode };
}

/** A /permission argument as a runner mode or auto-afk; full-access is refused outside OpenShell unless the host allows it. */
export function runnerPermissionArg(value: unknown, { sandboxed = false, env = process.env }: { sandboxed?: boolean; env?: NodeJS.ProcessEnv } = {}): { error: string; mode?: undefined } | { mode: string; error?: undefined } {
  const named = String(value ?? "").trim();
  if (!named) return { error: "Give a permission mode, for example /permission auto." };
  const mode = PERMISSION_VALUES.includes(named) ? named : Object.hasOwn(CLAUDE_CLI_MODES, named) ? (CLAUDE_CLI_MODES as Record<string, string>)[named] : "";
  if (!mode) {
    return { error: `/permission takes ${PERMISSION_VALUES.join(", ")} (Claude's default, acceptEdits and bypassPermissions also work); got ${JSON.stringify(named)}` };
  }
  if (mode === "full-access" && !sandboxed && env[ALLOW_HOST_AGENT_ENV] !== "1") return { error: `full-access runs only in OpenShell; set ${ALLOW_HOST_AGENT_ENV}=1 to allow it on the host` };
  return { mode };
}

/** /permission <mode>: a runner-owned session changes now; a terminal Claude session stores it for its next start or wake. */
async function permissionCommand(peer: SlashPeer, args: string, { setPermission }: SlashDeps): Promise<SlashResult> {
  const checked = runnerPermissionArg(args, { sandboxed: peer.sandbox === true || peer.place === "openshell" });
  if (checked.error) return { status: "failed", detail: checked.error };
  if (!setPermission) return { status: "unsupported", detail: "No store for the session's permission mode." };
  try {
    const where = await setPermission(peer, checked.mode as string);
    if (typeof where === "object" && where?.live) return { status: "succeeded", detail: where.live === checked.mode ? `Permission mode is now ${where.live}.` : `Permission mode is now ${where.live} (${checked.mode}).` };
    return { status: "succeeded", detail: `The next start or wake of this session uses ${checked.mode} (${where === "owned" ? "runner record" : "session registry"}).` };
  } catch (error) {
    return { status: "failed", detail: (error as Error).message };
  }
}

/** /mode <mode>: changes a live runner-owned session's permission mode through the runner's control route. */
async function modeCommand(peer: SlashPeer, args: string, { setMode }: SlashDeps): Promise<SlashResult> {
  const mode = String(args ?? "").trim();
  if (!mode) return { status: "failed", detail: "Give a permission mode, for example /mode auto." };
  if (!setMode) return { status: "unsupported", detail: "No runner for /mode." };
  try {
    const changed = await setMode(peer, mode);
    return { status: "succeeded", detail: `Permission mode is now ${changed.permissionMode}.` };
  } catch (error) {
    return { status: "failed", detail: (error as Error).message };
  }
}

/** A /model argument for the harness: Claude takes a bare name or anthropic/<model>; other harnesses get it as typed. */
export function modelArg(harness: string, value: unknown): { error: string; model?: undefined } | { model: string; error?: undefined } {
  const named = String(value ?? "").trim();
  if (!named) return { error: "Give a model, for example /model sonnet." };
  if (harness !== "claude" || !named.includes("/")) return { model: named };
  if (named.startsWith(CLAUDE_PROVIDER) && named.length > CLAUDE_PROVIDER.length) return { model: named.slice(CLAUDE_PROVIDER.length) };
  return { error: `Claude takes a bare model name or anthropic/<model>, for example /model sonnet; got ${JSON.stringify(named)}` };
}

/** /model <model>: a runner-owned session switches its live model through the runner's control route. */
async function modelCommand(peer: SlashPeer, args: string, { setModel }: SlashDeps): Promise<SlashResult> {
  const checked = modelArg(peer.harness, args);
  if (checked.error) return { status: "failed", detail: checked.error };
  if (!setModel) return { status: "unsupported", detail: "No runner for /model." };
  try {
    const switched = await setModel(peer, checked.model as string);
    return { status: "succeeded", detail: `Model is now ${switched.model || checked.model}.` };
  } catch (error) {
    return { status: "failed", detail: (error as Error).message };
  }
}

/** /team-permission <team> <mode>: validates both words, then asks the operator to confirm before the team.dot write. */
function teamPermissionCommand(args: string, { askTeamPermission }: SlashDeps): SlashResult {
  const [team, value, ...extra] = String(args ?? "").trim().split(/\s+/);
  if (!team || !value || extra.length) return { status: "failed", detail: "Use /team-permission <team> <mode>." };
  const checked = permissionArg(value);
  if (checked.error) return { status: "failed", detail: checked.error };
  if (!askTeamPermission) return { status: "unsupported", detail: "No team store for /team-permission." };
  return askTeamPermission(team, checked.mode as string);
}

/** Resolves {status, detail}; status is succeeded, failed, pending or unsupported. */
export async function slashCommand(peer: SlashPeer | null | undefined, { name, args = "" }: { name: string; args?: string }, { compact, opencode = opencodeRequest, setPermission, setMode, setModel, askTeamPermission }: SlashDeps = {}): Promise<SlashResult> {
  if (!peer || !verifiedSession(peer)) return { status: "unsupported", detail: "Missing a verified native session ID or workspace." };
  if (name === "team-permission") return teamPermissionCommand(args, { askTeamPermission });
  const support = commandSupport(peer.harness, name);
  if (support.status === "unsupported") return { status: "unsupported", detail: support.reason };
  if (name === "permission") return permissionCommand(peer, args, { setPermission });
  if (name === "mode") return modeCommand(peer, args, { setMode });
  if (name === "compact") {
    if (args) return { status: "unsupported", detail: COMPACT_ARGS[peer.harness] as string };
    return (compact as NonNullable<SlashDeps["compact"]>)(peer);
  }
  // OpenCode switches through its service API below; every other harness switches through the runner.
  if (name === "model" && peer.harness !== "opencode") return modelCommand(peer, args, { setModel });
  if (peer.harness !== "opencode") return { status: "unsupported", detail: support.reason };
  const path = `/api/session/${encodeURIComponent(peer.sessionId)}`;
  if (name === "model") {
    const ref = modelRef(args);
    if (!ref) return NEEDS_MODEL;
    const r = await opencode("POST", `${path}/model`, { body: ref });
    return r.ok ? { status: "succeeded", detail: `Switched the model to ${args}.` } : { status: "failed", detail: r.error as string };
  }
  const r = await opencode("POST", `${path}/command`, { body: { command: name, arguments: args } });
  return r.ok ? { status: "succeeded", detail: `Ran /${name}.` } : { status: "failed", detail: r.error as string };
}
