// Cursor adapter: one `<cursor cli> acp` child per owned session over stdio JSON-RPC, optionally inside an OpenShell sandbox.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EventType } from "@ag-ui/core";
import { answerOptionId, grantKey, permissionQuestion, selectPermissionOptionId } from "../../lib/acp/permission.ts";
import { flattenSelectChoices, modelConfigOption, sessionModels } from "../../lib/acp/sessionConfig.ts";
import { autoDefaults, sessionLabel } from "../../lib/config.ts";
import { exportSpans, otlpEndpoint, runRecorder } from "../../lib/cursor-trace.ts";
import { cursorBinary } from "../../lib/harness.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { argv, LAUNCH_BINARY } from "../../lib/harness.ts";
import { APPROVAL_REQUESTED, APPROVAL_RESOLVED, permissionSettings } from "../contract.ts";
import { builderPolicy } from "../../lib/builder.ts";
import { MANAGED_ENV, subagentDenial } from "../../lib/subagent-guard.ts";
import {
  commitUncommitted, destroyOwnedSandboxes, downloadTree, ensureSandbox as ensureSandboxIn, execArgv as sandboxExecArgv, runTool,
  sandboxLabels, sandboxName as sandboxNameFor, teamSandboxName, TOOLS, uploadFile, uploadLogins, uploadSecret, uploadTree,
} from "../../lib/sandbox.ts";
import { TOOL_ENV, uploadToolchain } from "../../lib/sandbox-tools.ts";
import { sandboxBus, sandboxDefaults } from "../../lib/builder/policy.ts";

// ACP protocolVersion 1 and the method names come from the ACP spec; `agent acp` answered `initialize`
// with protocolVersion 1 on 2026-11-22 (docs/owned-sessions-contract.md, Cursor adapter).
const PROTOCOL_VERSION = 1;
const SETUP_TIMEOUT_MS = 30_000;
const TOOL_TIMEOUT_MS = 60_000;
const SANDBOX_TIMEOUT_MS = 600_000;
const CLIENT = { name: "ai-collab-runner", version: "0" };
const OWNED = { AI_COLLAB_OWNED: "cursor" };
// Where a sandbox session's worktree lives inside the sandbox and the home its CLI runs with.
const SANDBOX_ROOT = "/sandbox";
const SANDBOX_HOME = "/sandbox/home";
const SANDBOX_BIN = "/sandbox/bin";
// The host bus, as the runner's sandbox stage publishes it (BUS_URL, lib/builder/policy.ts). The file is the only copy of the bearer token.
const TOKEN_IN = `${SANDBOX_HOME}/.config/ai-collab/ntfy-token`;
// The name the CLI is launched by inside a sandbox, whatever it is called on the host.
const SANDBOX_LAUNCHER = LAUNCH_BINARY.cursor;
// The CLI marks itself non-dumpable unless this is set; OpenShell then cannot read its /proc/<pid>/exe and denies its sockets (lib/builder.ts).
const SANDBOX_CURSOR_ENV = { CURSOR_AGENT_ALLOW_PROCESS_INSPECTION: "1" };
const GIT_TIMEOUT_MS = 120_000;
// How long shutdown waits for killed CLIs to exit before it waits on their sandbox releases.
const SHUTDOWN_EXIT_WAIT_MS = 5_000;
// The sandbox has no ai-collab hook script, so a managed child's subagentStart hook is a shell line gated on its env.
// Cursor has no switch that turns native subagents off (docs/spawn-agent-spec.md, A3); the sandbox is shared per project.
const quoteSh = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const SANDBOX_HOOKS = `${JSON.stringify({ version: 1, hooks: { subagentStart: [{
  command: `cat >/dev/null; if [ "$${MANAGED_ENV}" = 1 ]; then printf '%s\\n' ${quoteSh(JSON.stringify(subagentDenial("cursor")))}; else printf '{}\\n'; fi`, timeout: 10,
}] } }, null, 2)}\n`;

// The ai-collab bus MCP server a host session gets in session/new and load; a sandbox has no node or app tree to run it.
const BUS_MCP_SCRIPT = fileURLToPath(new URL("../../scripts/ai-collab-mcp.mjs", import.meta.url));
// Env the bus MCP server needs to find its config and project; secrets stay out of the ACP request.
const BUS_MCP_ENV = /^(HOME|PATH|XDG_[A-Z_]+|AI_COLLAB_[A-Z0-9_]+)$/;
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|KEY/;

/** The OpenShell sandbox name for a project: ai-collab-<project>, lowercase, at most 40 characters of project. */
export const sandboxName = (project) => sandboxNameFor(project);

/** Argv of the ACP server: `--force` when the mode asks for it, `--model` when one is named, then the `acp` subcommand. */
export function acpArgs({ force = false, model } = {}) {
  return argv("cursor", "acp", { force, model })[1];
}

/** Configured MCP servers in the ACP McpServer shape: an ACP array as given, or a Cursor mcp.json `mcpServers` record converted. */
export function acpMcpServers(configured) {
  if (Array.isArray(configured)) return configured.filter((s) => s && typeof s.name === "string" && s.name);
  if (!configured || typeof configured !== "object") return [];
  const pairs = (record) => Object.entries(record ?? {}).map(([name, value]) => ({ name, value: String(value) }));
  return Object.entries(configured).map(([name, s]) => {
    if (typeof s?.url === "string") return { type: s.type === "sse" ? "sse" : "http", name, url: s.url, headers: pairs(s.headers) };
    if (typeof s?.command === "string") return { name, command: s.command, args: Array.isArray(s.args) ? s.args.map(String) : [], env: pairs(s.env) };
    return null;
  }).filter(Boolean);
}

// The bus MCP server's env: HOME, PATH, XDG and AI_COLLAB variables without secrets, then its peer and project.
function busMcpEnv(env, project) {
  const vars = Object.entries(env).filter(([name]) => BUS_MCP_ENV.test(name) && !SECRET_ENV.test(name) && name !== "AI_COLLAB_OWNED");
  const fixed = { AI_COLLAB_PEER: "cursor", ...(project ? { AI_COLLAB_PROJECT: project } : {}) };
  return [...vars.filter(([name]) => !Object.hasOwn(fixed, name)), ...Object.entries(fixed)].map(([name, value]) => ({ name, value: String(value) }));
}

/**
 * The mcpServers of session/new, load and resume: the bus server on the host (a configured server of the same name
 * replaces it), then the configured ones; http and sse servers only when initialize advertised that transport.
 */
export function sessionMcpServers({ place, project, env = {}, configured, mcpCapabilities = {} } = {}) {
  const extra = acpMcpServers(configured);
  const bus = place === "openshell" || extra.some((s) => s.name === "ai-collab")
    ? [] : [{ name: "ai-collab", command: process.execPath, args: [BUS_MCP_SCRIPT, "cursor"], env: busMcpEnv(env, project) }];
  return [...bus, ...extra].filter((s) => (s.type === "http" ? mcpCapabilities.http === true : s.type === "sse" ? mcpCapabilities.sse === true : true));
}

/**
 * Argv that runs the Cursor CLI inside a sandbox: `openshell sandbox exec` with the session's workdir, the owned
 * marker, and the CLI's home (so it reads the auth file written there) . The CLI name defaults to `cursor-agent`,
 * the name inside the sandbox image, not the host's.
 */
export function execArgv({ openshell, sandbox, args, binary = LAUNCH_BINARY.cursor, workdir, env = {} }) {
  return sandboxExecArgv({
    openshell, sandbox, workdir, command: [binary, ...args],
    env: { AI_COLLAB_OWNED: "cursor", ...env },
  });
}

export { runTool };


function forceOf(permission, place) {
  const force = permission?.force === true;
  if (force && place !== "openshell") throw new Error("cursor full-access runs only in openshell");
  return force;
}

// Bytes of the child's stderr kept for the error that ends the connection; enough for a provider's limit message.
const STDERR_TAIL_MAX = 4000;

/** An ACP JSON-RPC error as an Error that keeps the envelope's code and data (a limit or auth error carries its detail there). */
function acpError(error) {
  const out = new Error(error.message ?? "ACP error");
  // UNVERIFIED: which codes cursor-agent uses for a usage limit; the envelope is kept whole so a classifier can read it.
  if (error.code !== undefined) out.code = error.code;
  if (error.data !== undefined) out.data = error.data;
  return out;
}

/** The error for a child that exited: the exit status plus the tail of its stderr, where a startup refusal lands. */
function exitError(code, signal, stderrTail) {
  const out = new Error(`cursor-agent acp exited (${signal ?? `code ${code}`})`);
  if (code !== null && code !== undefined) out.code = code;
  if (signal) out.signal = signal;
  const tail = String(stderrTail ?? "").trim();
  if (tail) out.stderr = tail;
  return out;
}

/** Everything an error carries, as one text for the limit classifier: its message, code, data and stderr tail. */
export function errorText(error) {
  const parts = [error?.message ?? String(error ?? "")];
  if (error?.code !== undefined) parts.push(typeof error.code === "object" ? JSON.stringify(error.code) : String(error.code));
  if (error?.data !== undefined) parts.push(typeof error.data === "string" ? error.data : JSON.stringify(error.data));
  if (error?.stderr) parts.push(String(error.stderr));
  return parts.filter(Boolean).join("\n");
}

// One ACP connection: newline-delimited JSON-RPC 2.0 over the child's stdio.
function connect(argv, { env, cwd, log, onRequest, onNotify }) {
  const child = spawn(argv[0], argv.slice(1), { env, cwd, shell: false, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map();
  let nextId = 1;
  let buffer = "";
  let dead = null;
  // The last lines the child wrote to stderr, kept for the error that ends the connection (limit text lives here).
  let stderrTail = "";
  const keepStderr = (chunk) => { stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_MAX); };
  let settleExit;
  const exited = new Promise((resolve) => { settleExit = resolve; });
  // A sandbox's `exec` client is not the process holding the pipes once it is killed: the remote command inherits
  // them, so they are destroyed here or the runner never exits after a close.
  const destroyStreams = () => {
    for (const stream of [child.stdin, child.stdout, child.stderr]) if (!stream.destroyed) stream.destroy();
  };
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (line.trim()) dispatch(line);
    }
  });
  child.stderr.on("data", (chunk) => { keepStderr(chunk); for (const line of chunk.split("\n")) if (line.trim()) log(line.trimEnd()); });
  child.on("error", (error) => fail(error));
  child.on("exit", (code, signal) => { fail(exitError(code, signal, stderrTail)); settleExit(); });

  function send(message) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }
  function dispatch(line) {
    let message;
    try { message = JSON.parse(line); } catch { log(`ignored non-JSON line from cursor-agent: ${line.slice(0, 200)}`); return; }
    if (message.method !== undefined && message.id !== undefined) return onRequest(message);
    if (message.method !== undefined) return onNotify(message.method, message.params ?? {});
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(acpError(message.error));
    else waiter.resolve(message.result);
  }
  function fail(error) {
    if (dead) return;
    dead = error;
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(error); }
    pending.clear();
  }

  return {
    pid: child.pid,
    get dead() { return dead; },
    request(method, params, timeoutMs) {
      if (dead) return Promise.reject(dead);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = timeoutMs ? setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs) : null;
        pending.set(id, { resolve, reject, timer });
        send({ id, method, params });
      });
    },
    notify: (method, params) => send({ method, params }),
    reply: (id, result) => send({ id, result }),
    replyError: (id, code, message) => send({ id, error: { code, message } }),
    kill: () => { child.kill("SIGTERM"); destroyStreams(); },
    closed: exited,
    child,
  };
}

/**
 * Uploads what a sandbox session needs and returns the exec env and workdir.
 *
 * Verified flow (docs/owned-sessions-contract.md, OpenShell): a sandbox gets no host bind mount, so the worktree
 * is uploaded before the run and downloaded after it; the CLI tree is uploaded once under SANDBOX_ROOT; auth is the
 * host's `$XDG_CONFIG_HOME/cursor/auth.json` (or `~/.config/cursor/auth.json`), written to a 0600 temp file and
 * uploaded, never passed in argv or --env, so it never reaches a log. Missing auth is not fatal: the CLI asks to log in.
 * The bus token is uploaded the same way when the host has one, and defaults.json points tokenFile at that path,
 * so send_to_all, reply_to_operator and ask_question can publish. A team worktree reuses the clone and still
 * gets the token: the marker skips only the worktree upload.
 */
export async function prepareSandbox({ openshell, env, sandbox, cwd, home = homedir(), project = "", cursorTree, launcher = SANDBOX_LAUNCHER, staged = new Set(), reuseWorktree = false, managed = false, log = () => {} }) {
  const remoteWork = `${SANDBOX_ROOT}/work`;
  const workdir = `${remoteWork}/${basename(cwd)}`;
  const marker = `${SANDBOX_ROOT}/.team-worktree-ready`;
  const exec = (command) => runTool(openshell, sandboxExecArgv({ openshell, sandbox, command }).slice(1), { env });
  const ready = reuseWorktree && (await exec(["test", "-f", marker])).code === 0;
  if (!ready) {
    if (existsSync(join(cwd, ".git"))) await uploadClone({ openshell, env, sandbox, cwd, remote: remoteWork });
    else await uploadTree({ openshell, env, sandbox, local: cwd, remote: remoteWork });
    if (reuseWorktree && (await exec(["touch", marker])).code !== 0) throw new Error("Could not mark team worktree ready");
  }
  await uploadToolchain({ openshell, env, sandbox, label: "cursor", log });
  const execEnv = { ...TOOL_ENV, HOME: SANDBOX_HOME, XDG_CONFIG_HOME: `${SANDBOX_HOME}/.config` };
  if (cursorTree) {
    // The host install tree is about 500 MB, so it is uploaded once per sandbox and reused after that; the
    // bin/ symlink is one small upload and always replaces the old target.
    if (!staged.has(sandbox)) {
      await uploadTree({ openshell, env, sandbox, local: cursorTree, remote: `${SANDBOX_ROOT}/agent` });
      staged.add(sandbox);
    }
    const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-bin-"));
    try {
      mkdirSync(join(dir, "bin"));
      symlinkSync(join(SANDBOX_ROOT, "agent", basename(cursorTree), launcher), join(dir, "bin", SANDBOX_LAUNCHER));
      // Its own directory (/sandbox/bin), so a second session's upload never lands on the first's.
      await uploadTree({ openshell, env, sandbox, local: join(dir, "bin"), remote: SANDBOX_ROOT, gitIgnore: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    execEnv.PATH = `${SANDBOX_BIN}:${TOOL_ENV.PATH}`;
  } else {
    // Nothing to upload: the binary must already be on the sandbox's own PATH (an image that ships it).
    log(`cursor: no CLI install tree found for ${launcher}; the sandbox's own PATH must have it`);
  }
  const authPath = [join(home, ".config", "cursor", "auth.json"), join(home, ".cursor", "auth.json")].find((p) => existsSync(p));
  if (authPath) {
    await uploadAuth({ openshell, env, sandbox, authPath, log });
  } else {
    log("cursor: no host auth.json found; the sandbox CLI will ask to log in");
  }
  // Claude and Codex logins too, as builders get them (operator decision 2026-11-23).
  await uploadLogins({ openshell, env, sandbox, home, remoteHome: SANDBOX_HOME, log });
  await stageNtfy({ openshell, env, sandbox, project, workdir, log });
  if (managed) {
    await stageHooks({ openshell, env, sandbox });
    execEnv[MANAGED_ENV] = "1";
  }
  return { workdir, env: execEnv };
}

// Writes the user-level hooks.json the sandbox CLI reads from $HOME/.cursor; a failure fails the start, so no child runs unblocked.
async function stageHooks({ openshell, env, sandbox }) {
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-hooks-"));
  try {
    writeFileSync(join(dir, "hooks.json"), SANDBOX_HOOKS);
    await uploadFile({ openshell, env, sandbox, local: join(dir, "hooks.json"), remoteDir: `${SANDBOX_HOME}/.cursor` });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The host's bus token file from defaults.json, or "" when none is configured.
function hostTokenFile(env) {
  const file = autoDefaults(env)?.tokenFile;
  return typeof file === "string" && existsSync(file) ? file : "";
}

// Uploads the bearer token and points the sandbox MCP at that file. The token stays out of argv, env and logs.
async function stageNtfy({ openshell, env, sandbox, project, workdir, log }) {
  const token = hostTokenFile(env);
  if (!token) return;
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-ntfy-"));
  try {
    const ntfy = sandboxBus(TOKEN_IN);
    const config = join(dir, "ai-collab");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "defaults.json"), sandboxDefaults({ tokenFile: TOKEN_IN }), { mode: 0o600 });
    if (project && workdir) writeFileSync(join(config, "projects.json"), `${JSON.stringify([{ root: workdir, project, ...ntfy }], null, 2)}\n`, { mode: 0o600 });
    // The directory upload replaces ai-collab/, so the token file goes in after it and is not wiped.
    await uploadTree({ openshell, env, sandbox, local: config, remote: dirname(dirname(TOKEN_IN)), gitIgnore: false });
    await uploadSecret({ openshell, env, sandbox, file: token, remoteDir: dirname(TOKEN_IN), name: basename(TOKEN_IN) });
  } catch (error) {
    log(`cursor: could not stage the bus token; sends from the sandbox will be refused (${error.message.split("\n")[0]})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Copies the auth file in through a 0600 temp file (a single-file upload keeps the mode), then deletes the temp file.
async function uploadAuth({ openshell, env, sandbox, authPath, log }) {
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-auth-"));
  const copy = join(dir, "auth.json");
  try {
    let auth = "";
    try { auth = readFileSync(authPath, "utf8"); } catch { auth = ""; }
    if (!auth) { log("cursor: the host auth.json is unreadable; the sandbox CLI will ask to log in"); return; }
    writeFileSync(copy, auth, { mode: 0o600 });
    await uploadFile({ openshell, env, sandbox, local: copy, remoteDir: `${SANDBOX_HOME}/.config/cursor` });
  } catch (error) {
    log(`cursor: could not stage the sandbox auth file; the CLI will ask to log in (${error.message})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Runs git with a fixed argv; throws with its stderr on a non-zero exit.
async function git(cwd, args, env) {
  const out = await runTool("git", ["-C", cwd, ...args], { env, timeoutMs: GIT_TIMEOUT_MS });
  if (out.code !== 0) throw new Error(`git ${args[0]} failed: ${(out.stderr || "").trim() || `exit ${out.code}`}`);
  return out.stdout;
}

/**
 * Uploads a git work tree as a self-contained clone of its checked-out branch, so git works inside the sandbox:
 * a linked worktree's .git is a file pointing into the host repo, which the sandbox does not have (as lib/builder.ts).
 */
export async function uploadClone({ openshell, env, sandbox, cwd, remote }) {
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-clone-"));
  const clone = join(dir, basename(cwd));
  try {
    const branch = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], env)).trim();
    await runTool("git", ["clone", "--quiet", "--no-hardlinks", ...(branch && branch !== "HEAD" ? ["--branch", branch] : []), cwd, clone], { env, timeoutMs: GIT_TIMEOUT_MS })
      .then((out) => { if (out.code !== 0) throw new Error(`git clone failed: ${(out.stderr || "").trim()}`); });
    await git(clone, ["remote", "remove", "origin"], env);
    for (const key of ["user.name", "user.email"]) {
      const value = (await runTool("git", ["-C", cwd, "config", key], { env })).stdout.trim();
      if (value) await git(clone, ["config", key, value], env);
    }
    const out = await runTool(openshell, ["sandbox", "upload", sandbox, `${clone}/`, `${remote.replace(/\/+$/, "")}/`, "--no-git-ignore"], { env, timeoutMs: SANDBOX_TIMEOUT_MS });
    if (out.code !== 0) throw new Error(`openshell sandbox upload failed: ${(out.stderr || "").trim() || `exit ${out.code}`}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Lands a sandbox clone's work on the host work tree the way builders do: uncommitted changes become one commit, then
 * the host branch fast-forwards to it. A branch that moved on the host keeps the download and says where it is.
 */
async function landClone({ openshell, env, sandbox, cwd, log, label, trailer }) {
  const incoming = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-back-"));
  const back = join(incoming, basename(cwd));
  let keep = false;
  try {
    await downloadTree({ openshell, env, sandbox, remote: `${SANDBOX_ROOT}/work/${basename(cwd)}`, local: back });
    if (!existsSync(join(back, ".git"))) throw new Error("the downloaded workspace has no git repository");
    await commitUncommitted({ git: (repo, args) => git(repo, args, env), repo: back, message: "chore(openshell): uncommitted work from a sandboxed session", trailer });
    const ahead = Number((await git(back, ["rev-list", "--count", "HEAD", "--not", (await git(cwd, ["rev-parse", "HEAD"], env)).trim()], env).catch(() => "0")).trim()) || 0;
    if (!ahead) return true;
    await git(cwd, ["fetch", "--quiet", back, "HEAD"], env);
    try {
      await git(cwd, ["merge", "--quiet", "--ff-only", "FETCH_HEAD"], env);
      log(`${label}: landed ${ahead} commit(s) from the sandbox on ${cwd}`);
    } catch (error) {
      keep = true;
      log(`${label}: could not fast-forward ${cwd}; the sandbox work is kept in ${back}: ${error.message}`);
      return false;
    }
    return true;
  } finally {
    if (!keep) rmSync(incoming, { recursive: true, force: true });
  }
}

/**
 * Copies the sandbox worktree back to the host after a run or on close: commits for a git work tree, files otherwise; never throws.
 * label prefixes the log lines and trailer ends the commit of loose work; both default to Cursor's.
 */
export async function syncSandboxBack({ openshell, env, sandbox, cwd, log = () => {}, label = "cursor", trailer = "Assisted-by: Cursor:cursor-agent" }) {
  try {
    if (existsSync(join(cwd, ".git"))) return await landClone({ openshell, env, sandbox, cwd, log, label, trailer });
    await downloadTree({ openshell, env, sandbox, remote: `${SANDBOX_ROOT}/work/${basename(cwd)}`, local: cwd });
    return true;
  } catch (error) {
    log(`${label}: could not copy edits back from the sandbox: ${error.message}`);
    return false;
  }
}

/** The network policy a Cursor sandbox gets when AI_COLLAB_OPENSHELL_POLICY names none: Cursor's API and the host's bus, for the uploaded CLI's binaries. */
export function cursorPolicy(cursorTree) {
  const inTree = `${SANDBOX_ROOT}/agent/${basename(cursorTree)}`;
  let files = [];
  try {
    files = readdirSync(cursorTree).filter((f) => { const st = statSync(join(cursorTree, f)); return st.isFile() && (st.mode & 0o111) !== 0; });
  } catch { /* no tree: the policy names no binary */ }
  return builderPolicy({ harness: "cursor", binaries: files.map((f) => `${inTree}/${f}`) });
}

// Writes cursorPolicy to a private file once per adapter and returns its path; "" without a CLI tree.
function writePolicy(cursorTree) {
  if (!cursorTree) return "";
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-cursor-policy-"));
  const file = join(dir, "policy.yaml");
  writeFileSync(file, `${JSON.stringify(cursorPolicy(cursorTree), null, 2)}\n`, { mode: 0o600 });
  return file;
}

/** Maps AG-UI output for one harness session: a run, its text and tool calls, and its approval cards. */
export default function cursorAdapter(config = {}) {
  const envOf = config.env ?? {};
  const openshellBin = envOf.AI_COLLAB_OPENSHELL_BIN || "openshell";
  // Both resolve against the caller's PATH: the service may start with a bare one.
  const lookupPath = config.path ?? envOf.PATH ?? process.env.PATH ?? "";
  const cursorBin = envOf.AI_COLLAB_CURSOR_BIN || cursorBinary(lookupPath);
  // The CLI tree uploaded into a sandbox: the version directory that holds the host binary's real path.
  const cursorTree = envOf.AI_COLLAB_CURSOR_TREE || treeOf(cursorBin, lookupPath);
  let policyPath = envOf.AI_COLLAB_OPENSHELL_POLICY || "";
  // writePolicy's temp dir ("" when the env names the policy), removed when its last session releases or at shutdown.
  let policyDir = "";
  let policyUsers = 0;
  const connections = new Set();
  // Sandbox releases in flight, including those a dying CLI starts; shutdown waits for them.
  const releasing = new Set();
  // One sandbox per project, reused: created by the first session and deleted when the last one closes.
  const sandboxes = new Map();
  // Sessions restored after a runner restart, by address. Each holds a claim on its sandbox until it resumes or closes.
  const restored = new Map();
  // Sandboxes whose (large) CLI tree is already uploaded; it is only re-uploaded into a new sandbox.
  const stagedTrees = new Set();

  // Starts the ACP child (inside the sandbox for openshell) and negotiates initialize; returns the session state.
  async function attach(spec, ctx) {
    const force = forceOf(spec.permission, spec.place);
    const cursorArgs = acpArgs({ force, model: spec.model });
    const env = { ...spec.env, ...OWNED };
    let argv;
    // A claimed sandbox (and the session that holds it) is released again on any failure below.
    let sandbox = null;
    // A restored session already holds its claim on the sandbox: resuming takes it over instead of counting a second one.
    const held = spec.address ? restored.get(spec.address) : undefined;
    if (held) restored.delete(spec.address);
    const session = {
      sessionId: null, run: null, approvals: new Map(), tools: new Map(), closed: false, ctx, sandbox: null, env, cwd: spec.cwd, model: spec.model, project: spec.project, owned: ownerOf(spec),
      // Grant keys (lib/acp/permission.ts grantKey) the operator allowed for the rest of this session; the runner answers those itself.
      grants: new Set(), loading: false, configOptions: null, modelState: null, init: null, place: spec.place, mcpConfigured: spec.mcpServers,
    };
    try {
      if (spec.place === "openshell") {
        // One sandbox per project, reused: created by the first session and deleted when the last one closes.
        const name = sandboxOf(spec);
        if (!policyPath) {
          policyPath = writePolicy(cursorTree);
          policyDir = policyPath && dirname(policyPath);
        }
        if (policyDir) {
          policyUsers++;
          session.policyDir = policyDir;
        }
        sandbox = await ensureSandboxIn({ openshell: openshellBin, env, name, policy: policyPath, labels: sandboxLabels({ project: spec.project, ...ownerOf(spec) }) });
        if (!held) claim(sandbox, spec.cwd);
        session.sandbox = sandbox;
        const prepared = await prepareSandbox({
          openshell: openshellBin, env, sandbox, cwd: spec.cwd, home: spec.home ?? spec.env?.HOME, project: spec.project, cursorTree,
          staged: stagedTrees, reuseWorktree: Boolean(spec.patternRun), managed: spec.managed === true, log: (l) => ctx.log(l),
        });
        argv = execArgv({ openshell: openshellBin, sandbox, args: cursorArgs, workdir: prepared.workdir, env: { ...prepared.env, ...SANDBOX_CURSOR_ENV } });
        // The CLI runs in the sandbox, so it must be told the sandbox path, not the host's.
        session.remoteCwd = prepared.workdir;
      } else {
        argv = [cursorBin, ...cursorArgs];
      }
    } catch (error) {
      await closeSandbox(session);
      throw error;
    }
    const conn = connect(argv, {
      env,
      cwd: spec.place === "openshell" ? undefined : spec.cwd,
      log: (line) => ctx.log(line),
      onRequest: (message) => handleRequest(session, conn, message),
      onNotify: (method, params) => handleNotify(session, method, params),
    });
    connections.add(conn);
    ctx.signal.addEventListener("abort", () => conn.kill(), { once: true });
    // A CLI that dies on its own (crash, sandbox delete) gives up its claim too, so no sandbox is left behind.
    conn.closed.then(() => { if (session.sandbox) void closeSandbox(session); });
    try {
      const init = await conn.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: CLIENT,
      }, SETUP_TIMEOUT_MS);
      session.init = init ?? {};
      if (spec.requireLoad && !resumeMethod(session)) throw new Error("the Cursor CLI advertises neither session/resume nor loadSession; the session cannot resume");
      return { conn, session };
    } catch (error) {
      // The CLI may have died before initialize answered; closing the connection is what ends a sandbox run.
      conn.kill();
      connections.delete(conn);
      await closeSandbox(session);
      throw error;
    }
  }

  // session/resume when the agent advertises it (no replay), else session/load; null when it offers neither.
  function resumeMethod(session) {
    const caps = session.init?.agentCapabilities ?? {};
    if (caps.sessionCapabilities?.resume != null) return "session/resume";
    return caps.loadSession === true ? "session/load" : null;
  }

  // The mcpServers this session sends on every session/new, load and resume.
  const mcpServersOf = (session) => sessionMcpServers({
    place: session.place, project: session.project, env: session.env, configured: session.mcpConfigured, mcpCapabilities: session.init?.agentCapabilities?.mcpCapabilities,
  });

  // Keeps what a session/new, load, resume or set_config_option response says about config options and models.
  function adoptConfig(session, response) {
    if (Array.isArray(response?.configOptions)) session.configOptions = response.configOptions;
    if (response?.models && typeof response.models === "object") session.modelState = response.models;
    session.model ||= sessionModels({ configOptions: session.configOptions, models: session.modelState }).current;
  }

  function handleRequest(session, conn, message) {
    if (message.method === "session/request_permission") return askPermission(session, conn, message);
    conn.replyError(message.id, -32601, `ai-collab does not serve ${message.method}`);
  }

  function handleNotify(session, method, params) {
    if (method !== "session/update") return;
    // session/load replays the whole conversation as session/update before it answers. The runner already holds that
    // history (durable log and bus), so the replay is dropped on purpose; the session is idle once load answers.
    if (session.loading) return;
    const update = params.update ?? {};
    if (update.sessionUpdate === "config_option_update") return adoptConfig(session, update);
    if (!session.run) return;
    const run = session.run;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        if (update.content?.type === "text" && typeof update.content.text === "string") run.text += update.content.text;
        return;
      case "tool_call": {
        if (typeof update.toolCallId !== "string") return;
        flushText(session, run);
        const toolCallName = update.title || update.kind || "tool";
        session.tools.set(update.toolCallId, toolCallName);
        run.trace?.toolStart(update.toolCallId, toolCallName, update.rawInput);
        session.ctx.emit({
          type: EventType.TOOL_CALL_CHUNK, toolCallId: update.toolCallId, toolCallName,
          delta: JSON.stringify(update.rawInput ?? {}, null, 2),
        });
        return;
      }
      case "tool_call_update": {
        if (typeof update.toolCallId !== "string" || !["completed", "failed"].includes(update.status)) return;
        const failed = update.status === "failed";
        run.trace?.toolEnd(update.toolCallId, { name: session.tools.get(update.toolCallId), failed });
        session.ctx.emit({
          type: EventType.TOOL_CALL_RESULT, toolCallId: update.toolCallId, messageId: `${update.toolCallId}:result`, role: "tool",
          content: resultText(update, failed),
          metadata: { aiCollab: { toolCallName: session.tools.get(update.toolCallId) ?? "tool", failed } },
        });
        session.tools.delete(update.toolCallId);
        return;
      }
      default:
        return;
    }
  }

  // A question-shaped request (Cursor's ask_question fallback) becomes a question card; a tool the operator allowed
  // for the session is answered here; anything else becomes an approval card.
  function askPermission(session, conn, message) {
    const request = message.params ?? {};
    const toolCall = request.toolCall ?? {};
    const toolCallName = toolCall.title || toolCall.kind || "tool";
    const question = permissionQuestion(request);
    const key = grantKey(toolCall);
    if (!question && session.grants.has(key)) {
      const optionId = selectPermissionOptionId(request, "acceptForSession");
      if (optionId) {
        conn.reply(message.id, { outcome: { outcome: "selected", optionId } });
        session.ctx.log(`cursor: allowed ${toolCallName} for this session (${key})`);
        return;
      }
    }
    const interruptId = randomUUID();
    session.approvals.set(interruptId, { rpcId: message.id, conn, request, question, key });
    if (question) {
      session.ctx.emit({
        type: EventType.CUSTOM, name: APPROVAL_REQUESTED,
        value: { interruptId, reason: "question", toolCallId: toolCall.toolCallId, toolCallName: "AskQuestion", summary: question.question.question, questions: [question.question] },
      });
      return;
    }
    const input = toolCall.rawInput === undefined ? "" : `: ${JSON.stringify(toolCall.rawInput).slice(0, 1000)}`;
    session.ctx.emit({
      type: EventType.CUSTOM, name: APPROVAL_REQUESTED,
      value: { interruptId, reason: "tool_approval", toolCallId: toolCall.toolCallId, toolCallName, summary: `${toolCallName}${input}` },
    });
  }

  // The option a decision picks and its resolve reason: a question's chosen label (else its skip), or allow once,
  // allow for the session (scope "session", remembered in session.grants), or reject once.
  function chosenOption(session, approval, decision) {
    const allow = decision.behavior === "allow";
    if (approval.question) {
      const picked = allow ? answerOptionId(approval.question, decision.answers) : undefined;
      if (picked) return { optionId: picked, reason: "answered" };
      return { optionId: approval.question.skipOptionId ?? selectPermissionOptionId(approval.request, "decline"), reason: "denied" };
    }
    const always = allow && decision.scope === "session";
    if (always) session.grants.add(approval.key);
    return { optionId: selectPermissionOptionId(approval.request, always ? "acceptForSession" : allow ? "accept" : "decline"), reason: allow ? "allowed" : "denied" };
  }

  function respond(session, interruptId, decision) {
    const approval = session.approvals.get(interruptId);
    if (!approval) return;
    session.approvals.delete(interruptId);
    const { optionId, reason } = chosenOption(session, approval, decision);
    if (optionId) {
      approval.conn.reply(approval.rpcId, { outcome: { outcome: "selected", optionId } });
      session.ctx.emit({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId, status: "resolved", reason } });
    } else {
      approval.conn.reply(approval.rpcId, { outcome: { outcome: "cancelled" } });
      session.ctx.emit({ type: EventType.CUSTOM, name: APPROVAL_RESOLVED, value: { interruptId, status: "cancelled", reason: "cancelled" } });
    }
  }

  function cancelApprovals(session) {
    for (const interruptId of [...session.approvals.keys()]) respond(session, interruptId, { behavior: "deny" });
  }

  function flushText(session, run) {
    if (!run.text) return;
    session.ctx.emit({ type: EventType.TEXT_MESSAGE_CHUNK, messageId: `${run.runId}:m${++run.messageSeq}`, role: "assistant", delta: run.text });
    run.text = "";
  }

  // Each run's OTLP trace (lib/cursor-trace.ts): model and tool calls; ACP reports no token counts. Never awaited.
  function exportRun(run, status) {
    if (run.trace) void exportSpans(run.trace.spans({ status }), { endpoint: otlpEndpoint({ ...process.env, ...envOf }) });
  }

  function endRun(session, run, outcome) {
    exportRun(run, outcome === "success" ? "ok" : outcome);
    flushText(session, run);
    cancelApprovals(session);
    session.run = null;
    session.ctx.emit({ type: EventType.RUN_FINISHED, threadId: threadOf(session), runId: run.runId, outcome: { type: outcome } });
  }

  function failRun(session, run, error) {
    exportRun(run, "error");
    cancelApprovals(session);
    session.run = null;
    // The message carries the ACP code, data and stderr tail too, so a limit classifier sees everything the error had.
    const text = errorText(error);
    session.ctx.emit({ type: EventType.RUN_ERROR, message: text, metadata: { aiCollab: { runId: run.runId, ...(error?.code !== undefined ? { code: error.code } : {}) } } });
  }

  const threadOf = (session) => `cursor#${sessionLabel(session.sessionId)}`;

  // The sandbox a session lives in: its team run's, else its project's. Deterministic, so a restart can name it again.
  const sandboxOf = ({ project, patternRun }) => (patternRun ? teamSandboxName(project, patternRun) : sandboxName(project));

  // The label kind and owner of a session's sandbox: its team run's, else its project's shared one.
  const ownerOf = ({ patternRun, project }) => (patternRun ? { kind: "team", owner: patternRun } : { kind: "session", owner: project });

  // Counts a session's claim on its project's sandbox; the sandbox is deleted when the last claim goes.
  function claim(name, cwd) {
    const known = sandboxes.get(name) ?? { cwd, refs: 0 };
    known.refs += 1;
    sandboxes.set(name, known);
  }

  // Copies a sandbox session's edits back to the host worktree, then drops the session's claim on the sandbox;
  // the sandbox is deleted when no session holds it any more. Logs rather than throws, and runs at most once.
  function closeSandbox(session) {
    if (!session.release) {
      session.release = releaseSandbox(session);
      releasing.add(session.release);
      session.release.finally(() => releasing.delete(session.release)).catch(() => {});
    }
    return session.release;
  }

  // Removes the written policy dir; the next sandbox session writes a fresh one.
  function dropPolicy() {
    if (!policyDir) return;
    rmSync(policyDir, { recursive: true, force: true });
    policyDir = "";
    policyPath = "";
    policyUsers = 0;
  }

  async function releaseSandbox(session) {
    if (session.policyDir) {
      if (session.policyDir === policyDir && --policyUsers === 0) dropPolicy();
      session.policyDir = "";
    }
    const name = session.sandbox;
    session.sandbox = null;
    const log = session.ctx.log;
    if (!name) return true;
    if (session.cwd) await syncSandboxBack({ openshell: openshellBin, env: session.env, sandbox: name, cwd: session.cwd, log });
    const known = sandboxes.get(name);
    if (known) {
      known.refs = Math.max(0, (known.refs ?? 1) - 1);
      if (known.refs > 0) return true;
      sandboxes.delete(name);
    }
    const out = await destroyOwnedSandboxes({ openshell: openshellBin, env: session.env, project: session.project, ...session.owned, legacyNames: [name], log });
    stagedTrees.delete(name);
    if (!out.ok) log(`cursor: could not delete sandbox ${name}: ${out.detail}`);
    return out.ok;
  }

  function makeHandle({ conn, session }) {
    return {
      get nativeId() { return session.sessionId; },
      async send(input) {
        if (session.run) throw new Error("a cursor run is already running");
        if (conn.dead) throw conn.dead;
        const runId = randomUUID();
        const run = { runId, text: "", messageSeq: 0, trace: runRecorder({ address: threadOf(session), role: "runner", model: session.model }) };
        session.run = run;
        session.ctx.emit({
          type: EventType.RUN_STARTED, threadId: threadOf(session), runId,
          input: { threadId: threadOf(session), runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
        });
        conn.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: input.text }] }, null)
          .then((result) => endRun(session, run, result?.stopReason === "cancelled" ? "cancelled" : "success"),
            (error) => failRun(session, run, error));
        return { runId };
      },
      async interrupt() {
        if (!session.run) return;
        conn.notify("session/cancel", { sessionId: session.sessionId });
        cancelApprovals(session);
      },
      async respond(interruptId, decision) { respond(session, interruptId, decision); },
      // session/set_config_option on the model option the session advertised, else the unstable session/set_model (an agent
      // without it answers -32601). cursor-agent 2026.11.22 implements both (its set_model calls set_config_option with configId "model"); not called live.
      async setModel(modelId) {
        if (conn.dead) throw conn.dead;
        if (session.run) throw new Error("the Cursor session must be idle to switch models");
        const option = modelConfigOption(session.configOptions);
        if (option) {
          const values = flattenSelectChoices(option.options).map((c) => c.value);
          // Cursor takes bracket overrides on a listed model, as `<model>[effort=high]` (`agent --help`, --model).
          if (values.length && !values.includes(modelId) && !values.includes(modelId.replace(/\[[^\]]*\]$/, ""))) throw new Error(`the Cursor session offers no model ${modelId}`);
          adoptConfig(session, await conn.request("session/set_config_option", { sessionId: session.sessionId, configId: option.id, value: modelId }, TOOL_TIMEOUT_MS));
        } else {
          await conn.request("session/set_model", { sessionId: session.sessionId, modelId }, TOOL_TIMEOUT_MS);
        }
        session.model = modelId;
      },
      // The session's models as the agent listed them in its last session response.
      models() { return sessionModels({ configOptions: session.configOptions, models: session.modelState }); },
      // Configured MCP servers outlive a runner restart, so resume sends the same list.
      resumeData() { return session.mcpConfigured === undefined ? {} : { mcpServers: session.mcpConfigured }; },
      // Copies the sandbox's commits to the host worktree for land finish; uncommitted work is refused so the two never diverge.
      async syncBack() {
        if (!session.sandbox || !session.cwd) throw new Error("this session has no sandbox to copy back");
        const command = [`${TOOLS}/bin/git`, "-C", `${SANDBOX_ROOT}/work/${basename(session.cwd)}`, "status", "--porcelain"];
        const status = await runTool(openshellBin, sandboxExecArgv({ openshell: openshellBin, sandbox: session.sandbox, command }).slice(1), { env: session.env });
        if (status.code !== 0) throw new Error(`git status in the sandbox failed: ${(status.stderr || "").trim() || `exit ${status.code}`}`);
        if (status.stdout.trim()) throw new Error("commit your work in the sandbox first");
        if (!(await syncSandboxBack({ openshell: openshellBin, env: session.env, sandbox: session.sandbox, cwd: session.cwd, log: session.ctx.log }))) {
          throw new Error("could not copy the sandbox commits to the host worktree");
        }
      },
      // Closing a sandbox session ends its CLI, copies its edits back, then deletes the sandbox.
      async close() {
        if (session.closed) return;
        session.closed = true;
        if (session.run) conn.notify("session/cancel", { sessionId: session.sessionId });
        cancelApprovals(session);
        conn.kill();
        connections.delete(conn);
        await closeSandbox(session);
      },
    };
  }

  return {
    harness: "cursor",
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: ["supervised", "full-access"], places: ["folder", "worktree", "openshell"] },

    async available(env = {}) {
      const out = await runTool(cursorBin, ["--version"], { env });
      return out.code === 0 ? { ok: true, detail: out.stdout.trim() } : { ok: false, detail: out.stderr.trim() || `${cursorBin} exited ${out.code}` };
    },

    async open(options, ctx) {
      const attached = await attach({ ...options, requireLoad: false }, ctx);
      try {
        const { session } = attached;
        const created = await attached.conn.request("session/new", { cwd: session.remoteCwd ?? options.cwd, mcpServers: mcpServersOf(session) }, SETUP_TIMEOUT_MS);
        session.sessionId = created.sessionId;
        adoptConfig(session, created);
        return makeHandle(attached);
      } catch (error) {
        attached.conn.kill();
        connections.delete(attached.conn);
        await closeSandbox(attached.session);
        throw error;
      }
    },

    async resume(record, ctx, env) {
      const settings = permissionSettings("cursor", record.permissionMode, record.place);
      if (settings.error) throw new Error(settings.error);
      const attached = await attach({
        project: record.project, cwd: record.cwd, place: record.place, permission: settings.settings,
        model: record.model, patternRun: record.patternRun, address: record.address, env, requireLoad: true, managed: record.managed === true,
        ...(record.resume?.mcpServers !== undefined ? { mcpServers: record.resume.mcpServers } : {}),
      }, ctx);
      try {
        const { session } = attached;
        session.sessionId = record.nativeId;
        const method = resumeMethod(session);
        session.loading = method === "session/load";
        try {
          adoptConfig(session, await attached.conn.request(method, { sessionId: record.nativeId, cwd: session.remoteCwd ?? record.cwd, mcpServers: mcpServersOf(session) }, TOOL_TIMEOUT_MS));
        } finally {
          session.loading = false;
        }
        return makeHandle(attached);
      } catch (error) {
        attached.conn.kill();
        connections.delete(attached.conn);
        await closeSandbox(attached.session);
        throw error;
      }
    },

    // UNVERIFIED: the `--list-models` output format; lines are read as "<id>" or "<id> - <label>".
    async listModels(env = {}) {
      const out = await runTool(cursorBin, ["--list-models"], { env, timeoutMs: TOOL_TIMEOUT_MS });
      if (out.code !== 0) throw new Error(`${cursorBin} --list-models failed: ${out.stderr.trim() || `exit ${out.code}`}`);
      return out.stdout.split("\n").map((l) => l.trim()).filter((l) => l && !/^(available|tip|loading)/i.test(l))
        .map((l) => { const [id, ...label] = l.split(/\s+-\s+/); return label.length ? { id, label: label.join(" - ") } : { id }; });
    },

    async listCommands() { return []; },

    /**
     * A session the runner restored after a restart has no handle and lost its in-memory sandbox claim. This names its
     * sandbox again and rebuilds the claim, so that closing it (release) syncs its edits back and frees the sandbox.
     */
    restore(record, ctx, env = {}) {
      if (record?.place !== "openshell" || record.status === "ended" || !record.address || restored.has(record.address)) return;
      const name = sandboxOf(record);
      claim(name, record.cwd);
      restored.set(record.address, { sessionId: record.nativeId, sandbox: name, cwd: record.cwd, env: { ...env, ...OWNED }, ctx, approvals: new Map(), closed: false, project: record.project, owned: ownerOf(record) });
    },

    /** Ends a restored session that never resumed: copies its edits back and deletes the sandbox when no other session holds it. */
    async release(record) {
      const session = restored.get(record?.address);
      if (!session) return true;
      restored.delete(record.address);
      session.closed = true;
      return closeSandbox(session);
    },

    async shutdown() {
      const exits = [...connections].map((conn) => conn.closed);
      for (const conn of connections) conn.kill();
      connections.clear();
      // A killed CLI's exit starts its session's release; wait for the exits, then for every release.
      let timer;
      const cap = new Promise((resolve) => { timer = setTimeout(resolve, SHUTDOWN_EXIT_WAIT_MS); });
      await Promise.race([Promise.allSettled(exits), cap]);
      clearTimeout(timer);
      await Promise.allSettled([...releasing]);
      dropPolicy();
    },
  };
}

// The directory a Cursor CLI install lives in: `~/.local/bin/agent` is a symlink into
// `~/.local/share/cursor-agent/versions/<v>/`, which holds the CLI and its bundled node.
export function treeOf(bin, path = "") {
  if (!bin) return "";
  const found = bin.includes("/") ? bin : findExecutable(bin, path);
  if (!found) return "";
  let real = found;
  try { real = realpathSync(found); } catch { return ""; }
  const dir = dirname(real);
  // Only the real layout counts: a lone binary (a test fake, a wrapper on PATH) has no tree to upload.
  return existsSync(join(dir, "node")) ? dir : "";
}

// Text of a finished tool call: the text content blocks, else the raw output, else a status word.
function resultText(update, failed) {
  const blocks = Array.isArray(update.content) ? update.content : [];
  const text = blocks.map((b) => (b?.type === "content" && b.content?.type === "text" ? b.content.text : "")).join("");
  if (text) return text;
  if (typeof update.rawOutput === "string" && update.rawOutput) return update.rawOutput;
  return failed ? "failed" : "completed";
}
