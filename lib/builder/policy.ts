// Sandbox policy, harness argv and hook settings: what a builder sandbox may reach and run.
import * as S from "../sandbox.ts";
import { readFileSync } from "node:fs";
import { argv } from "../harness.ts";
import type { Harness } from "../harness.ts";
import { TRACE_ENV } from "../cursor-trace.ts";
import { SANDBOX, TOOLS } from "../sandbox.ts";
import { normalizeHosts, readSandboxHosts, type SandboxHost } from "../sandbox-hosts.ts";

export const APP_IN = "/sandbox/tools/temmo";

export const CLAUDE_SETTINGS_IN = "/sandbox/home/.claude/builder-settings.json";

export const CLAUDE_MCP_IN = "/sandbox/home/.claude/builder-mcp.json";

export const CURSOR_DIR = "/sandbox/agent";

export const CODEX_DIR = "/sandbox/codex";

export const OPENCODE_DIR = "/sandbox/opencode";

export const CLAUDE_DIR = "/sandbox/claude";

export const PI_DIR = "/sandbox/pi";

export const CODE_MCP = "scripts/temmo-code-mcp.mjs";

// Codex feature switches a sandbox home sets: `apps` adds the ChatGPT connectors server (codex_apps, 26 tools) and `plugins`
// the account's remote plugin skills, both on by default in codex 0.171 (measured with app-server mcpServerStatus/list and skills/list, 2026-12-04).
export const CODEX_SANDBOX_FEATURES = { apps: false, plugins: false };

// API hosts per harness; Cursor's and Claude's api host were measured on 2026-11-22, Codex's are UNVERIFIED; Claude's OAuth hosts come from the network-config docs.
const API_HOSTS = {
  opencode: ["opencode.ai", "models.dev"],
  cursor: ["api2.cursor.sh", "api3.cursor.sh", "api4.cursor.sh", "agentn.global.api5.cursor.sh", "cursor.com"],
  codex: ["chatgpt.com", "api.openai.com", "auth.openai.com", "ab.chatgpt.com"],
  claude: ["api.anthropic.com", "platform.claude.com", "claude.ai"],
  // pi's providers come from its models.json; runner/adapters/pi-sandbox.ts adds their hosts and ports.
  pi: [],
};

// Harnesses whose API traffic skips OpenShell's TLS termination and L7 inspection.
const TLS_PASSTHROUGH = ["cursor", "opencode"];

export const NTFY_HOST = "host.openshell.internal";

export const NTFY_PORT = 8794;

// The host bus as every sandbox reaches it.
export const BUS_URL = `http://${NTFY_HOST}:${NTFY_PORT}`;

// The peers every publishing sandbox lists: all four harnesses, whoever stages it.
const SANDBOX_PEERS = "claude,codex,cursor,opencode";

/** The bus entry a sandbox config gets: the host url, and tokenFile (the in-sandbox path) only when the host has a token. */
export function sandboxBus(tokenFile?: string) {
  return { url: BUS_URL, ...(tokenFile ? { tokenFile } : {}) };
}

/** The defaults.json a publishing sandbox gets: the host bus, its peers, and tokenFile (the in-sandbox path) when the host has a token. */
export function sandboxDefaults({ tokenFile }: { tokenFile?: string }) {
  return `${JSON.stringify({ ...sandboxBus(tokenFile), peers: SANDBOX_PEERS }, null, 2)}\n`;
}

// Host hook events that feed `oncebitten capture` when the host config names none.
const CAPTURE_EVENTS = { cursor: ["beforeSubmitPrompt", "postToolUse", "postToolUseFailure"], codex: ["UserPromptSubmit"], claude: ["UserPromptSubmit", "PostToolUse", "PostToolUseFailure"] };

// A lean headless Claude builder: the built-in tools a builder edits and tests with; Glob and Grep must be named on Linux.
const CLAUDE_TOOLS = "Bash,Read,Edit,Write,Glob,Grep";

// Documented in code.claude.com/docs/en/env-vars: each turns off a feature or network call a headless builder never needs.
export const CLAUDE_ENV = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", DISABLE_AUTOUPDATER: "1",
  DISABLE_FEEDBACK_COMMAND: "1", DISABLE_COST_WARNINGS: "1", CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", CLAUDE_CODE_DISABLE_AGENT_VIEW: "1",
  CLAUDE_CODE_DISABLE_ARTIFACT: "1", ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
  CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
};

// The CLI marks itself non-dumpable unless this is set; OpenShell then cannot read its /proc/<pid>/exe and denies its DNS and sockets (measured 2026-11-22).
// The host traces a Cursor builder from its stream-json (lib/cursor-trace.ts), so its in-sandbox hooks record nothing.
export const CURSOR_ENV = { CURSOR_AGENT_ALLOW_PROCESS_INSPECTION: "1", [TRACE_ENV]: "launcher" };

// temmo MCP tools a builder never calls: sandbox task calls reach the host store (PR #160), but the supervisor owns a builder's task status.
const CLAUDE_MCP_DENY = ["task_list", "task_update", "team_start", "team_status", "pattern_start", "pattern_advance", "pattern_status", "pattern_list", "interrupt", "list_sessions"]
  .map((tool) => `mcp__temmo__${tool}`);

// Tools no sandboxed Claude uses: remote triggers, schedules, artifacts, workflows, phone pushes and host worktrees.
export const CLAUDE_SESSION_TOOL_DENY = ["RemoteTrigger", "Artifact", "ArtifactData", "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "PushNotification", "SendUserFile", "Workflow", "DesignSync", "EnterWorktree", "ExitWorktree"];

// Tools a builder never uses, denied by bare name so they leave the context even if --tools changes.
const CLAUDE_TOOL_DENY = ["Agent", "Task", "WebFetch", "WebSearch", "Skill", "RemoteTrigger", "Artifact", "ArtifactData", "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "PushNotification", "SendUserFile", "SendMessage", "Monitor", "Workflow", "DesignSync", "NotebookEdit", "EnterWorktree", "ExitWorktree"];

// Settings keys every sandboxed Claude (builder or runner session) turns off; checked against the 2.1.330 CLI's settings schema.
export const CLAUDE_LEAN_SETTINGS = {
  autoMemoryEnabled: false, disableBundledSkills: true, disableWorkflows: true, disableArtifact: true,
  disableRemoteControl: true, remoteControlAtStartup: false, promptSuggestionEnabled: false, awaySummaryEnabled: false,
  agentPushNotifEnabled: false, inputNeededNotifEnabled: false, feedbackSurveyRate: 0, spinnerTipsEnabled: false,
  enabledPlugins: { "cc-plugin-telemetry@builtin": false, "cc-plugin-privacy@builtin": false, "cc-plugin-agents-md@builtin": false, "cc-plugin-plugin-authoring@builtin": false },
};

// A headless builder also compacts late and drops the git instructions; the names are the ones the host's own settings.json uses.
const CLAUDE_SETTINGS = { autoCompactEnabled: true, autoCompactWindow: 250000, includeGitInstructions: false, ...CLAUDE_LEAN_SETTINGS };

/** Harness argv in the sandbox, its own sandbox off; Codex gets hook trust (docs/builders.md). */
export function harnessCommand({ harness, model, brief, workdir, launcher, builderCode }: { harness: string; model: string; brief: string; workdir: string; launcher?: string; builderCode?: boolean }) {
  const sandbox = { tools: TOOLS, claudeTools: CLAUDE_TOOLS, mcpIn: CLAUDE_MCP_IN, settingsIn: CLAUDE_SETTINGS_IN };
  const command = argv(harness as Harness, "builder", { model, brief, workdir, launcher, builderCode, sandbox });
  if (!command) throw new Error(`unknown harness ${harness}`);
  return [command[0], ...command[1]];
}

// Package registries a runner sandbox pulls dependencies from, for most languages (npm, PyPI, crates, Go, RubyGems, Maven and
// Gradle, NuGet, Packagist, Hex, pub, CRAN, conda). Only HTTPS on 443; OS packages (apt) are not listed.
export const PACKAGE_HOSTS = [
  "registry.npmjs.org", "registry.yarnpkg.com",
  "pypi.org", "files.pythonhosted.org",
  "index.crates.io", "static.crates.io", "crates.io",
  "proxy.golang.org", "sum.golang.org",
  "rubygems.org", "index.rubygems.org",
  "repo.maven.apache.org", "repo1.maven.org", "plugins.gradle.org", "services.gradle.org",
  "api.nuget.org", "globalcdn.nuget.org",
  "repo.packagist.org",
  "repo.hex.pm", "hex.pm",
  "pub.dev",
  "cran.r-project.org",
  "conda.anaconda.org",
];

// The OpenShell rest proxy refuses a `%2F` in the path (connect EACCES). npm sends one for every scoped package
// (`/@scope%2fname`, measured 2026-12-01). The same refusal applies to any host in this rule, so PyPI, crates, Go,
// RubyGems, Maven and Gradle, NuGet, Packagist, Hex, pub, CRAN and conda allow an encoded slash too.

// The executables a package install runs: the sandbox image's standard install prefixes (/usr is read-only there) and the
// uploaded tools tree, so an interpreter or package manager there reaches the registries. A glob matches real paths.
export const PACKAGE_BINARIES = ["/usr/bin/**", "/usr/local/bin/**", "/usr/lib/**", "/usr/local/lib/**", `${TOOLS}/**`];

/** The sandbox policy (JSON is YAML): the harness's API hosts and the host's bus port, for the named binaries only.
 *  `packages` adds the package-registry rule (PACKAGE_HOSTS, for PACKAGE_BINARIES); runner sandboxes set it, builders do not.
 *  Personal hosts from `~/.config/temmo/sandbox-hosts.json` (or `userHosts`) become a `personal` rule; regenerating
 *  policy never writes that file. Pass `userHosts: []` to omit them (tests). */
export function builderPolicy({ harness, binaries, ntfyBinaries = [], packages = false, userHosts }: {
  harness: string; binaries: string[]; ntfyBinaries?: string[]; packages?: boolean; userHosts?: Array<string | SandboxHost>;
}) {
  // Cursor and OpenCode keep their own TLS: through the TLS-terminating proxy Zen refuses free models (measured 2026-11-22).
  const apiEndpoint = (host: string) => TLS_PASSTHROUGH.includes(harness)
    ? { host, port: 443, protocol: "tcp", tls: "skip" }
    : endpoint(host, 443);
  const endpoint = (host: string, port: number) => ({ host, port, protocol: "rest", access: "full" });
  const hosts: string[] = API_HOSTS[harness as keyof typeof API_HOSTS];
  const binary = (path: string) => ({ path });
  const personal = normalizeHosts(userHosts ?? readSandboxHosts());
  // Keyed by policy name: callers add entries (host providers) beside these. fromEntries keeps the inferred
  // endpoint shapes while still typing the dictionary by name, so piPolicy and opencodePolicy can add their own.
  const networkPolicies = Object.fromEntries([
    ...(hosts.length ? [[harness, { name: harness, endpoints: hosts.map(apiEndpoint), binaries: binaries.map(binary) }]] : []),
    // The policy entry keeps its pre-rename key and name, so a policy reapplied to a live sandbox is unchanged.
    ["ai_collab", { name: "ai-collab", endpoints: [endpoint(NTFY_HOST, NTFY_PORT)], binaries: [...binaries, ...ntfyBinaries].map(binary) }],
    ...(packages ? [["packages", { name: "packages", endpoints: PACKAGE_HOSTS.map((host) => ({ ...endpoint(host, 443), allow_encoded_slash: true })), binaries: PACKAGE_BINARIES.map(binary) }]] : []),
    ...(personal.length ? [["personal", {
      name: "personal",
      endpoints: personal.map(({ host, port }) => ({ ...endpoint(host, port), allow_encoded_slash: true })),
      binaries: [...binaries, ...ntfyBinaries, ...PACKAGE_BINARIES].map(binary),
    }]] : []),
  ]);
  return {
    version: 1,
    filesystem_policy: {
      include_workdir: true,
      read_only: ["/usr", "/lib", "/bin", "/proc", "/dev/urandom", "/etc", "/var/log"],
      read_write: [SANDBOX, "/tmp", "/dev/null"],
    },
    landlock: { compatibility: "best_effort" },
    network_policies: networkPolicies,
  };
}

/** The lean Claude settings file: feature switches, denied tools, and the capture hooks. */
export function claudeSettings(events: string[]) {
  return { ...CLAUDE_SETTINGS, permissions: { deny: [...CLAUDE_TOOL_DENY, ...CLAUDE_MCP_DENY] }, ...captureHooks("claude", events) };
}

/** The only MCP servers a Claude builder gets: temmo, and code mode when its script exists; none without node. */
export function claudeMcpConfig({ node, project, codeMode }: { node: string; project: string; codeMode: boolean }) {
  if (!node) return { mcpServers: {} };
  const server = (script: string) => ({ command: `${TOOLS}/node/bin/node`, args: [`${APP_IN}/${script}`], env: { TEMMO_PROJECT: project, TEMMO_PEER: "claude" } });
  return { mcpServers: { "temmo": server("scripts/temmo-mcp.mjs"), ...(codeMode ? { "temmo-code": server(CODE_MCP) } : {}) } };
}

/** Hook settings that save every capture payload in the sandbox: Cursor's hooks.json, Codex's, or Claude's settings hooks. */
export function captureHooks(harness: string, events: string[]) {
  const command = `${TOOLS}/bin/ob-capture ${harness}`;
  if (harness === "cursor") return { version: 1, hooks: Object.fromEntries(events.map((e) => [e, [{ command }]])) };
  return { hooks: Object.fromEntries(events.map((e) => [e, [{ hooks: [{ type: "command", command }] }]])) };
}

/** Hook events whose host commands run `oncebitten capture`, read from the host's hooks.json; defaults when none. */
export function hostCaptureEvents(harness: string, file: string) {
  let hooks: Record<string, unknown> = {};
  try { hooks = JSON.parse(readFileSync(file, "utf8")).hooks ?? {}; } catch { return CAPTURE_EVENTS[harness as keyof typeof CAPTURE_EVENTS]; }
  const captures = (entry: unknown): boolean => {
    const e = entry as { command?: unknown; hooks?: unknown[] } | undefined;
    return /oncebitten\S*'?\s+capture/.test(String(e?.command ?? "")) || (e?.hooks ?? []).some(captures);
  };
  const events = Object.entries(hooks).filter(([, list]) => Array.isArray(list) && list.some(captures)).map(([event]) => event);
  return events.length ? events : CAPTURE_EVENTS[harness as keyof typeof CAPTURE_EVENTS];
}
