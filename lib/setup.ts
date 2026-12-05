/**
 * `temmo setup`: writes defaults.json with a bus token, installs the local message bus and every
 * detected harness plugin and the UI user service, then prints phone-access steps. Reruns skip finished steps.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { productionDistDir } from "./ui-build-output.ts";
import { configDir, listProjects } from "./config.ts";
import { ensureOperatorToken, operatorTokenFile } from "./operator-token.ts";
import { pgReachable } from "./postgres.ts";
import { inFlight } from "./deploy-tree.ts";
import { legacyUnitsInstalled, migrateDirs, migrateRepoDirs, migrateUnits } from "./rename-migration.ts";
import { readJson } from "./store.ts";
import { PLUGIN_COPY_MAX_BYTES, packPluginCopy, pluginUpdateCommands } from "./plugin-copy.ts";

export { PLUGIN_COPY_MAX_BYTES, packPluginCopy };
import { installCursorPlugin, packageRoot } from "./install-cursor.ts";
import { installOpenCode } from "./install-opencode.ts";
import { piMissing, piVersionProblem } from "./pi.ts";

interface Harness { peer: string; bin: string; fallback?: string }
interface RunResult { code: number; stdout: string; stderr: string }
interface RunOptions { env?: NodeJS.ProcessEnv; cwd?: string; stdio?: "inherit" }
type Run = (cmd: string, args: string[], opts?: RunOptions) => RunResult
type Which = (bin: string, env: NodeJS.ProcessEnv) => string
interface Defaults { url?: string; tokenFile?: string; peers?: string }
interface Flags { port?: string; "no-ui"?: boolean; agent?: string[]; force?: boolean }
interface SetupOptions { env?: NodeJS.ProcessEnv; home?: string; out?: NodeJS.WritableStream; run?: Run; which?: Which; root?: string; turns?: (env: NodeJS.ProcessEnv) => Promise<string[]> }

const BUS_PORT = 8794;
const UI_PORT = 8795;
// npx unpacks into a cache that npm may delete; setup moves itself here so plugins and the UI keep a stable path.
const APP_DIR = [".local", "share", "temmo", "app"];
// Claude and Codex copy their marketplace folder; a checkout with worktrees once made a 42 GB plugin cache.
const SHARE_DIR = [".local", "share", "temmo"];
const SKIP_COPY = new Set(["node_modules", ".git", path.join("web", ".next"), path.join("web", ".next-demo"), path.join("web", ".next-builds"), "site"]);
const OPTIONS = { port: { type: "string" }, "no-ui": { type: "boolean" }, agent: { type: "string", multiple: true }, force: { type: "boolean" } } as const;
const HARNESSES = [
  { peer: "claude", bin: "claude" },
  { peer: "codex", bin: "codex" },
  // Cursor renamed its CLI to `agent`; the older `cursor-agent` still counts as installed.
  { peer: "cursor", bin: "agent", fallback: "cursor-agent" },
  { peer: "opencode", bin: "opencode" },
  { peer: "pi", bin: "pi" },
];

/** Whether one harness's CLI is installed: its binary, or else the fallback name older installs use. */
function installed(h: Harness, env: NodeJS.ProcessEnv, which: Which): string {
  return which(h.bin, env) || (h.fallback ? which(h.fallback, env) : "");
}

function defaultRun(cmd: string, args: string[], opts: RunOptions = {}): RunResult {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts, env: { ...process.env, ...opts.env } });
  return { code: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || String(r.error?.message || "") };
}

function defaultWhich(bin: string, env: NodeJS.ProcessEnv): string {
  for (const dir of String(env.PATH || "").split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, bin))) return path.join(dir, bin);
  }
  return "";
}

function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

// A bus token: tk_ plus 29 lowercase alphanumerics, the shape older ntfy tokens had.
function busToken(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(29);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `tk_${out}`;
}

function busUnit(root: string, port: number): string {
  // No start limit: a bus that exits while Postgres restarts keeps retrying every RestartSec until Postgres is back.
  return `[Unit]
Description=Temmo message bus
StartLimitIntervalSec=0

[Service]
ExecStart=${process.execPath} ${path.join(root, "scripts", "temmo-bus.mjs")}
Environment=TEMMO_BUS_PORT=${port}
Restart=on-failure
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
`;
}

// Installs and starts the bus user service; an existing unit is left alone.
function installBus({ root, home, run, which, env, port }: { root: string; home: string; run: Run; which: Which; env: NodeJS.ProcessEnv; port: number }): string {
  const unit = path.join(home, ".config", "systemd", "user", "temmo-bus.service");
  if (fs.existsSync(unit)) return `kept ${unit}`;
  if (!which("systemctl", env)) return `no systemd: run \`node ${path.join(root, "scripts", "temmo-bus.mjs")}\` in the background`;
  fs.mkdirSync(path.dirname(unit), { recursive: true });
  fs.writeFileSync(unit, busUnit(root, port));
  run("systemctl", ["--user", "daemon-reload"]);
  const r = run("systemctl", ["--user", "enable", "--now", "temmo-bus"]);
  return r.code === 0 ? `running on http://127.0.0.1:${port}` : `systemctl enable failed: ${r.stderr.trim()}`;
}

// Codex VS Code loads a plugin's hooks and skills but not its mcpServers, so an interactive Codex
// gets no bus tools from the plugin alone. config.toml mcp_servers load in every Codex surface, and
// Codex keys servers by name, so these coexist with the plugin's and the runner's -c declarations.
const CODEX_FRAGMENT_BEGIN = "# BEGIN TEMMO MANAGED CODEX CONFIG FRAGMENT";
const CODEX_FRAGMENT_END = "# END TEMMO MANAGED CODEX CONFIG FRAGMENT";
// The fragment an install from before the rename wrote ([mcp_servers.ai-collab]); replaced by ours.
const LEGACY_FRAGMENT_BEGIN = "# BEGIN AI-COLLAB MANAGED CODEX CONFIG FRAGMENT";
const LEGACY_FRAGMENT_END = "# END AI-COLLAB MANAGED CODEX CONFIG FRAGMENT";

function codexMcpFragment(pluginDir: string): string {
  const script = (name: string) => JSON.stringify(path.join(pluginDir, "scripts", `${name}-mcp.mjs`));
  return [
    CODEX_FRAGMENT_BEGIN,
    "[mcp_servers.temmo]",
    'command = "node"',
    `args = [${script("temmo")}, "codex"]`,
    "",
    "[mcp_servers.temmo-code]",
    'command = "node"',
    `args = [${script("temmo-code")}, "codex"]`,
    "tool_timeout_sec = 150",
    CODEX_FRAGMENT_END,
  ].join("\n");
}

/** Write or refresh the managed mcp_servers fragment in a Codex config.toml; says what changed. */
export function ensureCodexMcpServers(file: string, pluginDir: string): "added" | "updated" | "kept" {
  const fragment = codexMcpFragment(pluginDir);
  let existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const oldBegin = existing.indexOf(LEGACY_FRAGMENT_BEGIN);
  const oldEnd = existing.indexOf(LEGACY_FRAGMENT_END);
  let dropped = false;
  if (oldBegin >= 0 && oldEnd > oldBegin) {
    existing = existing.slice(0, oldBegin) + existing.slice(oldEnd + LEGACY_FRAGMENT_END.length).replace(/^\n+/, "");
    dropped = true;
  }
  const begin = existing.indexOf(CODEX_FRAGMENT_BEGIN);
  const end = existing.indexOf(CODEX_FRAGMENT_END);
  let next: string;
  let action: "added" | "updated" | "kept";
  if (begin >= 0 && end > begin) {
    const stop = end + CODEX_FRAGMENT_END.length;
    if (existing.slice(begin, stop) === fragment && !dropped) return "kept";
    next = existing.slice(0, begin) + fragment + existing.slice(stop);
    action = "updated";
  } else {
    const sep = existing.trim() ? (existing.endsWith("\n") ? "\n" : "\n\n") : "";
    next = `${existing}${sep}${fragment}\n`;
    action = dropped ? "updated" : "added";
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return action;
}

// The Claude plugin and marketplace an install from before the rename added; both plugins would run every hook.
const LEGACY_CLAUDE_PLUGIN = "ai-collab@ai-collab";
const LEGACY_MARKETPLACE = "ai-collab";

/** Whether a harness's plugin record still names the old ai-collab plugin or marketplace (a quoted key). */
function legacyRecorded(...files: string[]): boolean {
  return files.some((file) => { try { return fs.readFileSync(file, "utf8").includes(`"${LEGACY_MARKETPLACE}`); } catch { return false; } });
}

/** Uninstalls the old ai-collab Claude plugin and its marketplace when Claude still records them; says what it did. */
function removeLegacyClaudePlugin({ home, env, run }: { home: string; env: NodeJS.ProcessEnv; run: Run }): string {
  const plugins = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "plugins");
  if (!legacyRecorded(path.join(plugins, "installed_plugins.json"), path.join(plugins, "known_marketplaces.json"))) return "";
  const failed: string[] = [];
  for (const args of [["plugin", "uninstall", LEGACY_CLAUDE_PLUGIN], ["plugin", "marketplace", "remove", LEGACY_MARKETPLACE]]) {
    const r = run("claude", args);
    if (r.code !== 0 && !/not (found|installed)/i.test(r.stderr + r.stdout)) failed.push(`claude ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  }
  return failed.length ? failed.join("; ") : "removed the old ai-collab plugin";
}

function installPlugin(peer: string, { root, home, env, run }: { root: string; home: string; env: NodeJS.ProcessEnv; run: Run }): string {
  const url = new URL("../package.json", import.meta.url).href;
  if (peer === "claude" || peer === "codex") {
    let copy;
    try { copy = packPluginCopy(root, path.join(home, ...SHARE_DIR, `${peer}-plugin`)).dest; }
    catch (error) { return `plugin copy failed: ${(error as Error).message}`; }
    root = copy;
  }
  if (peer === "claude") {
    for (const args of [["plugin", "marketplace", "add", root], ["plugin", "install", "temmo@temmo"]]) {
      const r = run("claude", args);
      if (r.code !== 0 && !/already/i.test(r.stderr + r.stdout)) return `claude ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`;
    }
    // "already installed" leaves the old version recorded; update moves it to the refreshed copy.
    for (const args of pluginUpdateCommands("claude")) {
      const r = run("claude", args);
      if (r.code !== 0) return `claude ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`;
    }
    return removeLegacyClaudePlugin({ home, env, run });
  }
  if (peer === "codex") {
    for (const args of [["plugin", "marketplace", "add", root], ["plugin", "add", "temmo@temmo"]]) {
      const r = run("codex", args);
      if (r.code !== 0 && !/already/i.test(r.stderr + r.stdout)) return `codex ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`;
    }
    let note = "restart Codex and trust the hooks in /hooks";
    if (legacyRecorded(path.join(env.CODEX_HOME || path.join(home, ".codex"), "config.toml"))) note += "; remove the old ai-collab plugin in Codex's /plugins";
    try {
      const wrote = ensureCodexMcpServers(path.join(home, ".codex", "config.toml"), root);
      if (wrote !== "kept") note += `; mcp_servers ${wrote} in config.toml`;
    } catch (error) {
      note += `; config.toml mcp_servers failed: ${(error as Error).message}`;
    }
    return note;
  }
  if (peer === "cursor") {
    const r = installCursorPlugin({ home, importMetaUrl: url, copy: true });
    return r.ok ? "restart running Cursor sessions" : `failed: ${r.message}`;
  }
  const r = installOpenCode({ home, env, importMetaUrl: url });
  return r.ok === false ? `failed: ${r.message}` : "restart OpenCode";
}

// pi installs nothing: the runner loads lib/pi-extension.mjs with -e and pi's built-in MCP serves the tools (docs/pi.md).
function piNote(h: Harness, { env, run, which }: { env: NodeJS.ProcessEnv; run: Run; which: Which }): string {
  if (!installed(h, env, which)) return piMissing();
  const r = run("pi", ["--version"], { env: { PI_OFFLINE: "1" } });
  return piVersionProblem(`${r.stdout}\n${r.stderr}`) || "nothing to install; the runner loads the temmo extension with -e and pi's built-in MCP serves the tools";
}

function uiUnit(root: string): string {
  const next = path.join(root, "node_modules", "next", "dist", "bin", "next");
  return `[Unit]
Description=Temmo UI

[Service]
WorkingDirectory=${root}
Environment=NODE_ENV=production
# Environment=TEMMO_UI_ORIGIN=https://<host>.<tailnet>.ts.net
ExecStart=${process.execPath} ${next} start ${path.join(root, "web")} -H 127.0.0.1 -p ${UI_PORT}
Restart=on-failure
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
`;
}

// Builds the UI if needed and installs a systemd user unit; an existing unit is left alone.
function installUi({ root, home, run, which, env }: { root: string; home: string; run: Run; which: Which; env: NodeJS.ProcessEnv }): string {
  const unit = path.join(home, ".config", "systemd", "user", "temmo-ui.service");
  if (fs.existsSync(unit)) return `kept ${unit}`;
  if (!which("systemctl", env)) return `no systemd: run \`npm run ui\` in ${root}`;
  if (!fs.existsSync(path.join(root, "web", productionDistDir(path.join(root, "web")), "BUILD_ID"))) {
    const r = run(process.execPath, [path.join(root, "deploy", "build-ui.mjs")], { cwd: root });
    if (r.code !== 0) return `build failed: ${(r.stderr || r.stdout).trim().split("\n").slice(-3).join(" ")}`;
  }
  fs.mkdirSync(path.dirname(unit), { recursive: true });
  fs.writeFileSync(unit, uiUnit(root));
  run("systemctl", ["--user", "daemon-reload"]);
  const r = run("systemctl", ["--user", "enable", "--now", "temmo-ui"]);
  return r.code === 0 ? `running on http://127.0.0.1:${UI_PORT}` : `systemctl enable failed: ${r.stderr.trim()}`;
}

// Copies the package out of the npx cache, installs its dependencies, and reruns setup from the copy.
function relocate(root: string, home: string, argv: string[], { run, say }: { run: Run; say: (line: string) => void }): number {
  const dest = path.join(home, ...APP_DIR);
  say(`install: copying temmo to ${dest}`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(root, dest, { recursive: true, filter: (from) => !SKIP_COPY.has(path.relative(root, from)) });
  // A published package carries no package-lock.json; a git checkout does.
  const verb = fs.existsSync(path.join(dest, "package-lock.json")) ? "ci" : "install";
  const npm = run("npm", [verb, "--omit=dev", "--no-audit", "--no-fund"], { cwd: dest });
  if (npm.code !== 0) { say(`install: npm ci failed: ${(npm.stderr || npm.stdout).trim().split("\n").slice(-3).join(" ")}`); return 1; }
  return run(process.execPath, [path.join(dest, "scripts", "temmo.mjs"), "setup", ...argv], { stdio: "inherit" }).code;
}

/** The harnesses to install: --agent names (comma or repeated), else every one on PATH; throws on an unknown name. */
function chosenHarnesses(agents: string[] | undefined, env: NodeJS.ProcessEnv, which: Which): Harness[] {
  if (!agents?.length) return HARNESSES.filter(h => installed(h, env, which));
  const names = agents.flatMap(a => a.split(",")).map(a => a.trim().toLowerCase()).filter(Boolean);
  const unknown = names.filter(n => !HARNESSES.some(h => h.peer === n));
  if (unknown.length) throw new Error(`unknown --agent ${unknown.join(", ")}; pick from ${HARNESSES.map(h => h.peer).join(", ")}`);
  return HARNESSES.filter(h => names.includes(h.peer));
}

/** Runs setup and returns an exit code; run, which and root are injectable for tests. */
export async function setup(argv: string[] = [], { env = process.env, home = env.HOME || os.homedir(), out = process.stdout, run = defaultRun, which = defaultWhich, root = packageRoot(import.meta.url) as string, turns = inFlight }: SetupOptions = {}): Promise<number> {
  const say = (line: string) => out.write(`${line}\n`);
  let flags: Flags;
  try { flags = parseArgs({ args: argv, options: OPTIONS, strict: true }).values; } catch (err) { say(`setup: ${(err as Error).message}`); return 2; }
  // The rename stops the old units before it moves their dirs: a running service could recreate an old dir between the
  // move and its symlink and split the state. It runs before the npx relocation, which then lands in the new share dir.
  const homeEnv = { ...env, HOME: home };
  if (legacyUnitsInstalled(homeEnv) && which("systemctl", env)) {
    // Stopping the old runner kills its agents mid-turn, so the rename waits for an idle runner.
    const busy = flags.force ? [] : await turns(homeEnv);
    if (busy.length) say(`rename: ${busy.length} runner turn(s) in flight (${busy.join(", ")}); the old units and dirs stay until a rerun when idle, or --force`);
    else for (const note of migrateUnits({ env: homeEnv, run, beforeStart: () => migrateDirs(homeEnv) })) say(`rename: ${note}`);
  } else for (const note of migrateDirs(homeEnv)) say(`rename: ${note}`);
  // Each joined repo's .ai-collab folder; a session reads through the link it leaves, so the runner need not be idle.
  for (const note of migrateRepoDirs(listProjects(homeEnv).map((project) => String(project.root)), run)) say(`rename: ${note}`);
  if (root.split(path.sep).includes("_npx")) return relocate(root, home, argv, { run, say });
  let found;
  try { found = chosenHarnesses(flags.agent, env, which); } catch (err) { say(`setup: ${(err as Error).message}`); return 2; }
  const defaultsFile = path.join(configDir({ ...env, HOME: home }), "defaults.json");
  let defaults = readJson<Defaults>(defaultsFile);

  if (defaults?.url && defaults?.tokenFile) say(`bus: using ${defaults.url} from ${defaultsFile}`);
  else {
    const port = Number(flags.port) || BUS_PORT;
    const token = busToken();
    const tokenFile = path.join(path.dirname(defaultsFile), "bus-token");
    writePrivate(tokenFile, `${token}\n`);
    defaults = { url: `http://127.0.0.1:${port}`, tokenFile, peers: found.map(h => h.peer).join(",") };
    writePrivate(defaultsFile, `${JSON.stringify(defaults, null, 2)}\n`);
    say(`bus: ${installBus({ root, home, run, which, env, port })}; token in ${tokenFile}`);
    if (!(await pgReachable(env))) say("bus: stores events in Postgres, which is not running: run `temmo postgres up`, then `systemctl --user restart temmo-bus`");
  }
  // The UI server's own credential; agents never get it (docs/security.md#operator-verified-messages).
  ensureOperatorToken({ ...env, HOME: home });
  say(`operator token: ${operatorTokenFile({ ...env, HOME: home })} (read only by the UI server)`);
  say("projects: every git repo joins under its folder name; add an empty .temmo-off file to keep a repo out");

  if (!found.length) say("harnesses: none found on PATH (claude, codex, agent, opencode, pi); pick with --agent claude,cursor");
  for (const h of found) {
    // Claude Code and Codex install through their CLI; Cursor and OpenCode plugins are plain files.
    if ((h.peer === "claude" || h.peer === "codex") && !installed(h, env, which)) { say(`${h.peer}: ${h.bin} not found on PATH; install it, then rerun`); continue; }
    if (h.peer === "pi") { say(`pi: ${piNote(h, { env, run, which })}`); continue; }
    const note = installPlugin(h.peer, { root, home, env, run });
    say(`${h.peer}: ${note.startsWith("failed") || note.includes(" failed") ? note : `installed${note ? `; ${note}` : ""}`}`);
  }

  if (!flags["no-ui"]) say(`ui: ${installUi({ root, home, run, which, env })}`);
  say(`
Phone access (setup changes nothing on your network):
  1. Install Tailscale on this machine and your phone, both signed in to one tailnet.
  2. tailscale serve --bg --https=443 http://127.0.0.1:${UI_PORT}
  3. Set TEMMO_UI_ORIGIN to the printed https URL in ~/.config/systemd/user/temmo-ui.service,
     then: systemctl --user restart temmo-ui
  4. Open that URL on your phone and add it to the home screen.`);
  return 0;
}
