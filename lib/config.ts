import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { readJson } from "./store.ts";
import { TOPIC_PREFIX, appDir } from "./names.ts";
import { claudePermissionError, FALLBACK_MODEL, formatHarnessModel, parseHarnessModel } from "./harness.ts";

export const DEFAULT_URL = "http://127.0.0.1:8794";
// Longest message body. The bus takes 64 KB per publish and the client wraps the envelope in a second JSON
// string, so SEND_MAX_BYTES leaves room for that escaping.
export const MAX_BODY_CHARS = 16000;
export const SESSION_LABEL = /^[a-f0-9]{16}$/;
export const AFK_WAIT_DEFAULT_S = 600;
// Phone approval wait; the approval hooks are registered with a 600 s timeout, so the wait ends first.
export const APPROVAL_DEFAULT_S = 540;
export const APPROVAL_MAX_S = 570;
// The encoded envelope cap for a message with an attachment (it travels in the query string, and the HTTP
// header limit is 16 KB) and for the generated envelopes: cards, receipts and activity.
export const MESSAGE_MAX_BYTES = 4095;
// The encoded envelope cap for a plain message.
export const SEND_MAX_BYTES = 30000;

// 1-24 chars: lowercase letters and digits, single hyphens inside, no leading/trailing hyphen.
// Names never contain "--", which keeps topic names unambiguous across project/peer pairs.
const NAME_RE = /^(?=.{1,24}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
// A GitHub login: 1-39 letters, digits and single inner hyphens; the "by" field of UI-sent envelopes.
const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
// originIdentity's cache: a root outside any repo is asked again after this long, since a parent may become one.
const ORIGIN_UNKNOWN_TTL_MS = 60_000;
const ORIGIN_CACHE_MAX = 256;
const origins = new Map<string, { key: string; value: string; at: number }>();

// oxlint-disable-next-line typescript/no-explicit-any -- defaults.json and projects.json entries are user JSON read field by field
type Json = any;
/** A loaded, valid-or-not session config (enabled says whether it can talk to the bus). */
export type LoadedConfig = {
  url: string; token: string; owner?: string; project: string; peer: string; peers: string[]; session: string; stateDir: string;
  timeoutMs: number; pollIntervalMs: number; afkWaitS: number; stopCap: number; stopPollMs: number; importantMaxS: number; approvalS: number;
  activity: boolean; wire: "agui" | "legacy"; enabled: boolean; reason: string; auto?: true; root?: string; parent?: string;
};
export type DisabledConfig = { enabled: false; reason: string };

export function sessionLabel(id: unknown): string {
  return typeof id === "string" && id
    ? createHash("sha256").update(id).digest("hex").slice(0, 16)
    : "";
}

export function isValidName<T>(name: T): name is T & string {
  return typeof name === "string" && name.length <= 24 && NAME_RE.test(name);
}

export function isGithubLogin<T>(login: T): login is T & string {
  return typeof login === "string" && GITHUB_LOGIN.test(login);
}

// Topics are project-scoped, use only [a-z0-9-], and stay within ntfy's 64-char limit
// (worst case: 10 + 24 + 6 + 24 = 64).
export const statusTopic = (project: string) => `${TOPIC_PREFIX}${project}--status`;
export const inboxTopic = (project: string, peer: string) => `${TOPIC_PREFIX}${project}--to--${peer}`;
export const broadcastTopic = (project: string) => `${TOPIC_PREFIX}${project}--to--all`;
// Read receipts for delivered messages; never read by claimInbox and never rendered as chat.
export const receiptsTopic = (project: string) => `${TOPIC_PREFIX}${project}--receipts`;
// Hook activity stream; never read by claimInbox and never rendered as chat.
export const activityTopic = (project: string) => `${TOPIC_PREFIX}${project}--activity`;
// A thread channel's posts (docs/threads.md "Thread channels"); delivery reads the inboxes, never this topic.
export const threadTopic = (project: string, threadId: string) => `${TOPIC_PREFIX}${project}--th-${threadId.replace(/^th_/, "")}`;

function intEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return appDir("config", env);
}

/** The state directory: TEMMO_STATE_DIR, else $XDG_STATE_HOME/temmo. */
export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TEMMO_STATE_DIR || appDir("state", env);
}

/** defaults.json: url, tokenFile, peers and other settings shared by every auto-joined git repo; null when absent. */
export function autoDefaults(env: NodeJS.ProcessEnv = process.env): Json {
  const value = readJson(path.join(configDir(env), "defaults.json"));
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

/**
 * The host's temmo checkout, which deploy, landing and prune's protection use: TEMMO_HOST_CHECKOUT, else defaults.json
 * "hostCheckout", else ~/ai-collab, where the first host keeps it (docs/rename.md). Set either one to move the checkout.
 */
export function hostCheckout(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.TEMMO_HOST_CHECKOUT || autoDefaults(env)?.hostCheckout;
  return typeof set === "string" && path.isAbsolute(set) ? path.resolve(set) : path.join(env.HOME || homedir(), "ai-collab");
}

/** Whether the host deploys origin/main on a timer: TEMMO_AUTO_DEPLOY when set, else defaults.json autoDeploy; off by default. */
export function autoDeployEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TEMMO_AUTO_DEPLOY !== undefined && env.TEMMO_AUTO_DEPLOY !== "") return /^(1|true|on|yes)$/i.test(env.TEMMO_AUTO_DEPLOY.trim());
  return autoDefaults(env)?.autoDeploy === true;
}

// Built-in new-session default: Cursor on DeepSeek; defaults.json's startDefault replaces it.
export const START_DEFAULT = formatHarnessModel({ harness: "cursor", model: FALLBACK_MODEL });

/** The new-session default as {harness, model} from defaults.json's startDefault ("harness:model"), else START_DEFAULT. */
export function startDefaultSetting(env: NodeJS.ProcessEnv = process.env) {
  const parsed = parseHarnessModel(autoDefaults(env)?.startDefault);
  return parsed?.model ? parsed : parseHarnessModel(START_DEFAULT);
}

// Built-in place for a new session when the caller names none; defaults.json's startPlace replaces it.
export const START_PLACE = "openshell";
const START_PLACE_NAMES: unknown[] = ["folder", "worktree", "openshell"];

/** The configured start place: defaults.json startPlace when it names folder, worktree or openshell, else START_PLACE. */
export function startPlaceSetting(env: NodeJS.ProcessEnv = process.env): string {
  const value = autoDefaults(env)?.startPlace;
  return START_PLACE_NAMES.includes(value) ? value : START_PLACE;
}

/** The configured Claude permission mode as {mode}: defaults.json claudePermissionMode ("auto" when absent), else {error}. */
export function claudePermissionSetting(env: NodeJS.ProcessEnv = process.env) {
  const value = autoDefaults(env)?.claudePermissionMode ?? "auto";
  const error = claudePermissionError(value);
  return error ? { error: `defaults.json ${error}` } : { mode: value };
}

// How long a running session may go with no adapter event before the runner warns its parent and deploy stops holding for it.
export const STALL_MS_DEFAULT = 1_800_000;

/** Milliseconds of silence that marks a running turn stalled: TEMMO_STALL_MS, default 30 min; anything else falls back. */
export function stallLimitMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.TEMMO_STALL_MS);
  return Number.isFinite(value) && value > 0 ? value : STALL_MS_DEFAULT;
}

// The context token count at which a session restarts with its pad (roadmap stage 3, decision 5); 0 disables the restart.
export const PAD_RESTART_TOKENS_DEFAULT = 50_000;

/** Context tokens that trigger a pad restart: TEMMO_PAD_RESTART_TOKENS, default 50 000; 0 disables, anything else falls back. */
export function padRestartTokens(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.TEMMO_PAD_RESTART_TOKENS ?? "").trim();
  if (raw === "" || !/^\d+$/.test(raw)) return PAD_RESTART_TOKENS_DEFAULT;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : PAD_RESTART_TOKENS_DEFAULT;
}

/** A folder name as a project name: lowercase, other runs become one hyphen, at most 24 chars; "" when nothing is left. */
export function projectName(folder: string): string {
  const name = String(folder).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24).replace(/^-+|-+$/g, "");
  return isValidName(name) ? name : "";
}

/** The main working tree of the git repo holding cwd (a linked worktree resolves to its main repo), or "". */
export function gitRoot(cwd: string): string {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, ".git");
    try {
      if (statSync(dotGit).isDirectory()) return dir;
      const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
      const common = gitdir && /^(.*)[\/]\.git[\/]worktrees[\/][^\/]+$/.exec(path.resolve(dir, gitdir));
      return common ? common[1] : dir;
    } catch { /* not here */ }
    if (path.dirname(dir) === dir) return "";
  }
}

/** The --local git config file git reads from root, or "" when no .git sits at or above it. */
function gitConfigFile(root: string): string {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, ".git");
    try {
      if (statSync(dotGit).isDirectory()) return path.join(dotGit, "config");
      const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
      if (!gitdir) return "";
      const own = path.resolve(dir, gitdir);
      let common = own;
      try { common = path.resolve(own, readFileSync(path.join(own, "commondir"), "utf8").trim()); } catch { /* not a linked worktree */ }
      return path.join(common, "config");
    } catch { /* not here */ }
    if (path.dirname(dir) === dir) return "";
  }
}

/** Stat fingerprint of a file; git rewrites its config by rename, so the inode changes with every write. */
function fingerprint(file: string): string {
  try {
    const s = statSync(file);
    return `${file}:${s.ino}:${s.mtimeMs}:${s.size}`;
  } catch {
    return `${file}:missing`;
  }
}

/**
 * originIdentity memoized per root: listProjects runs on every UI snapshot, and one git spawn per root per call starved
 * the UI server's event loop. A hit needs an unchanged config file; a root outside any repo is rechecked after a TTL.
 */
function originIdentity(root: string): string {
  const config = gitConfigFile(root);
  const key = config ? fingerprint(config) : `none:${fingerprint(root)}`;
  const hit = origins.get(root);
  if (hit && hit.key === key && (config || Date.now() - hit.at < ORIGIN_UNKNOWN_TTL_MS)) return hit.value;
  const value = readOriginIdentity(root);
  if (origins.size >= ORIGIN_CACHE_MAX) origins.clear();
  origins.set(root, { key, value, at: Date.now() });
  return value;
}

/** remote.origin.url from the repo's --local config file, as `git config --local --get` reports it; undefined leaves it to git. */
export function originUrlFromFile(root: string): string | undefined {
  const file = gitConfigFile(root);
  if (!file) return "";
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  // Includes and quoted or escaped values need git's own parser.
  if (/^\s*\[\s*include/im.test(text)) return undefined;
  let inOrigin = false;
  let url = "";
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]*)\]\s*(.*)$/.exec(line);
    if (header) {
      if (header[2] && !/^[;#]/.test(header[2])) return undefined;
      const name = /^\s*([A-Za-z0-9.-]+)(?:\s+"([^"\\]*)")?\s*$/.exec(header[1]);
      if (!name) return undefined;
      const section = name[1].toLowerCase();
      inOrigin = name[2] === undefined ? section === "remote.origin" : section === "remote" && name[2] === "origin";
      continue;
    }
    const entry = inOrigin ? /^\s*url\s*=(.*)$/i.exec(line) : null;
    if (!entry) continue;
    if (/["\\]/.test(entry[1])) return undefined;
    url = entry[1].replace(/[;#].*$/, "").trim();
  }
  return url;
}

/** Repository identity shared by worktrees and checkouts with the same origin. */
function readOriginIdentity(root: string): string {
  let origin = originUrlFromFile(root);
  if (origin === undefined) {
    try {
      origin = execFileSync("git", ["config", "--local", "--get", "remote.origin.url"], {
        cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000,
      }).trim();
    } catch {
      return "";
    }
  }
  if (!origin) return "";
  const scp = !origin.includes("://") && /^(?:[\w.-]+@)?([\w.-]+):(.+)$/.exec(origin);
  try {
    const url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : origin);
    if (url.host) return url.host.toLowerCase() + url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    if (url.protocol === "file:") return path.resolve(decodeURIComponent(url.pathname));
  } catch { /* local path */ }
  return path.resolve(root, origin);
}

function autoProjectName(root: string, origin: string): string {
  if (!origin) return projectName(path.basename(root));
  const name = projectName(path.basename(origin).replace(/\.git$/, "").slice(0, 11)) || "repo";
  const hash = createHash("sha256").update(origin).digest("hex").slice(0, 12);
  return `${name}-${hash}`;
}

/** Entries of projects.json with an absolute root; [] when the file is missing or invalid. */
function explicitProjects(env: NodeJS.ProcessEnv): Json[] {
  const projects = readJson(path.join(configDir(env), "projects.json"));
  return Array.isArray(projects)
    ? projects.filter((project: Json) => typeof project?.root === "string" && path.isAbsolute(project.root))
    : [];
}

/** projects.json entries, then auto-joined repos (recorded by their sessions) not shadowed by a projects.json name. */
export function listProjects(env: NodeJS.ProcessEnv = process.env): Json[] {
  const explicit = explicitProjects(env);
  const defaults = autoDefaults(env);
  if (!defaults) return explicit;
  const taken = new Set(explicit.map((p) => p.project));
  const dir = path.join(stateDir(env), "auto-projects");
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort(); } catch { /* none yet */ }
  const registeredOrigins = new Set(explicit.map((p) => originIdentity(p.root)).filter(Boolean));
  const auto: Json[] = [];
  for (const file of files) {
    const { root }: Json = readJson(path.join(dir, file)) || {};
    const project = file.slice(0, -5);
    if (typeof root !== "string" || !path.isAbsolute(root) || taken.has(project)) continue;
    const origin = originIdentity(root);
    if (registeredOrigins.has(origin) || autoProjectName(root, origin) !== project) continue;
    taken.add(project);
    auto.push({ ...defaults, root, project, auto: true });
  }
  return [...explicit, ...auto];
}

function projectSettings(env: NodeJS.ProcessEnv, cwd: string): Json {
  try {
    const current = path.resolve(cwd);
    const explicit = explicitProjects(env);
    const match = explicit
      .filter((project) => {
        const relative = path.relative(project.root, current);
        return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
      })
      .sort((a, b) => path.resolve(b.root).length - path.resolve(a.root).length)[0];
    if (match) return match;
    const found = gitRoot(current);
    const origin = found ? originIdentity(found) : "";
    const registered = found && explicit.find((p) => gitRoot(p.root) === found || (origin && originIdentity(p.root) === origin));
    if (registered) return registered;
    // Repos auto-join when defaults.json exists, unless the repo has .temmo-off (or the older .ai-collab-off).
    // A repo at the home folder itself (dotfiles) never joins: harnesses that run hooks from home would all land there.
    const defaults = autoDefaults(env);
    const root = defaults && found && path.resolve(found) !== path.resolve(env.HOME || homedir()) ? found : "";
    const project = root ? autoProjectName(root, origin) : "";
    const off = [".temmo-off", ".ai-collab-off"].some((name) => existsSync(path.join(root, name)));
    return project && !off ? { ...defaults, root, project, auto: true } : {};
  } catch {
    return {};
  }
}

/**
 * The environment a hook or MCP server of this harness should load its identity from. A child agent inherits its
 * parent's shell environment, so a session never takes TEMMO_SESSION from it (hooks know their own session),
 * and a child (TEMMO_PARENT set) takes its harness as its peer name instead of an inherited TEMMO_PEER.
 */
export function ownEnv(env: NodeJS.ProcessEnv, host: string): NodeJS.ProcessEnv {
  const out = { ...env };
  // Cursor's agent shell exports its conversation ID, so a harness started from it names its Cursor parent.
  if (!out.TEMMO_PARENT && host && host !== "cursor" && out.CURSOR_CONVERSATION_ID) out.TEMMO_PARENT = `cursor#${sessionLabel(out.CURSOR_CONVERSATION_ID)}`;
  if (!parentAddress(out) || !isValidName(host)) return out;
  delete out.TEMMO_SESSION;
  if (host !== "cursor") delete out.CURSOR_CONVERSATION_ID;
  out.TEMMO_PEER = host;
  return out;
}

/** The address of the agent that started this one (TEMMO_PARENT), or "" when unset or malformed. */
export function parentAddress(env: NodeJS.ProcessEnv): string {
  const value = String(env.TEMMO_PARENT || "").trim();
  const [peer, label, ...extra] = value.split("#");
  return isValidName(peer) && peer !== "all" && SESSION_LABEL.test(label || "") && !extra.length ? value : "";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, { cwd = process.cwd(), host = "", session = "" }: { cwd?: string; host?: string; session?: string } = {}): LoadedConfig | DisabledConfig {
  const settings = projectSettings(env, cwd);
  let token = env.TEMMO_TOKEN;
  if (token === undefined && !env.TEMMO_URL && typeof settings.tokenFile === "string" && path.isAbsolute(settings.tokenFile)) {
    try {
      token = readFileSync(settings.tokenFile, "utf8");
    } catch {
      return { enabled: false, reason: "could not read configured bus token file" };
    }
  }
  const label = session || env.TEMMO_SESSION || sessionLabel(env.CURSOR_CONVERSATION_ID);
  // The project root rides along whenever it matches the resolved project, so surfaces can live in the project.
  const project = String(env.TEMMO_PROJECT || settings.project || "").trim();
  const root = typeof settings.root === "string" && project && project === settings.project ? settings.root : "";
  const cfg: LoadedConfig = {
    url: String(env.TEMMO_URL || settings.url || DEFAULT_URL).trim().replace(/\/+$/, ""),
    token: String(token || "").trim(),
    ...(!settings.auto && isGithubLogin(settings.owner) && !env.TEMMO_PROJECT ? { owner: settings.owner.toLowerCase() } : {}),
    project,
    peer: String(env.TEMMO_PEER || (settings.project && (host || (env.CURSOR_CONVERSATION_ID ? "cursor" : ""))) || "").trim(),
    peers: [],
    session: SESSION_LABEL.test(label) ? label : "",
    stateDir: stateDir(env),
    timeoutMs: intEnv(env.TEMMO_TIMEOUT_MS, 2000, 200, 15000),
    pollIntervalMs: intEnv(env.TEMMO_POLL_INTERVAL_MS, 10000, 0, 3600000),
    afkWaitS: intEnv(env.TEMMO_AFK_WAIT_S ?? settings.afkWaitSeconds, AFK_WAIT_DEFAULT_S, 0, 86400),
    stopCap: intEnv(env.TEMMO_STOP_CAP, 5, 0, 50),
    stopPollMs: intEnv(env.TEMMO_STOP_POLL_MS, 5000, 50, 60000),
    importantMaxS: intEnv(env.TEMMO_IMPORTANT_MAX_S, 86400, 0, 7 * 86400),
    approvalS: intEnv(env.TEMMO_APPROVAL_S, APPROVAL_DEFAULT_S, 0, APPROVAL_MAX_S),
    activity: !/^(off|0|false|no)$/i.test(String(env.TEMMO_ACTIVITY ?? settings.activity ?? "on").trim()),
    wire: String(env.TEMMO_WIRE ?? settings.wire ?? "agui").trim() === "agui" ? "agui" : "legacy",
    enabled: false,
    reason: "",
    ...(settings.auto && !env.TEMMO_PROJECT ? { auto: true } : {}),
    ...(root ? { root } : {}),
  };

  const problems: string[] = [];
  if (!cfg.project || !cfg.peer) problems.push("set TEMMO_PROJECT and TEMMO_PEER to enable");
  if (cfg.project && !isValidName(cfg.project)) {
    problems.push("TEMMO_PROJECT must be 1-24 chars of a-z, 0-9 and single hyphens");
  }
  if (cfg.peer && (!isValidName(cfg.peer) || cfg.peer === "all")) {
    problems.push("TEMMO_PEER must be 1-24 chars of a-z, 0-9 and single hyphens, not 'all'");
  }

  const listed = String(env.TEMMO_PEERS || settings.peers || "").split(",").map((s) => s.trim()).filter(Boolean);
  const invalid = listed.filter((p) => !isValidName(p) || p === "all");
  if (invalid.length) problems.push(`TEMMO_PEERS has invalid name(s): ${invalid.join(", ")}`);
  cfg.peers = [...new Set(listed)];

  try {
    const u = new URL(cfg.url);
    if (!/^https?:$/.test(u.protocol)) problems.push("TEMMO_URL must be http or https");
  } catch {
    problems.push("TEMMO_URL is not a valid URL");
  }

  // A parent that is this very session (its own Bash exports TEMMO_PARENT for its children) is no parent.
  const parent = parentAddress(env);
  cfg.parent = parent && parent !== `${cfg.peer}#${cfg.session}` ? parent : "";

  cfg.enabled = problems.length === 0;
  cfg.reason = problems.join("; ");
  return cfg;
}

/** One config per projects.json entry, loaded from that entry's root; per-session env vars are ignored. */
export function loadProjects(env: NodeJS.ProcessEnv = process.env, { host = "" }: { host?: string } = {}): LoadedConfig[] {
  const { TEMMO_PROJECT, TEMMO_PEER, TEMMO_PEERS, TEMMO_SESSION, ...shared } = env;
  const found = new Map<string, LoadedConfig>();
  for (const entry of listProjects(env)) {
    if (!isValidName(entry.project)) continue;
    const cfg = loadConfig(shared, { cwd: entry.root, host });
    if (cfg.enabled && cfg.project === entry.project && !found.has(cfg.project)) found.set(cfg.project, cfg);
  }
  return [...found.values()];
}
