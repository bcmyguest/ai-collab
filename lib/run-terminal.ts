/**
 * Run in terminal: an agent proposes a script, the operator reads it in the UI and clicks Run, and the UI server runs it.
 * Requests live under <stateDir>/<project>/run-terminal/<id>/; decision.json is created once (O_EXCL), so a request runs
 * at most once. Nothing here reads the bus: the only path to decideRun is the UI server's authenticated HTTP route.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { autoDefaults } from "./config.ts";
import { readJson, writeFileAtomic } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- request, decision and result files are JSON any same-user process can write
type Json = any;
export type RunRequest = { id: string; project: string; session: string; script: string; cwd: string; reason: string; sha256: string; timeoutS: number; createdAt: number; expiresAt: number };
export type RunStatus = { id: string; sha256: string; expiresAt: string; status: string; by?: string; why?: string };
export type RunDecision = { id: string; status: string };
type RunCfg = { peer: string; session?: string; project: string; stateDir: string };
type Update = () => void;

export const RUN_ID = /^[a-f0-9]{24}$/;
export const SCRIPT_MAX_BYTES = 64 * 1024;
export const REASON_MAX = 300;
export const TIMEOUT_DEFAULT_S = 300;
export const TIMEOUT_MAX_S = 3600;
export const TTL_DEFAULT_S = 15 * 60;
const TTL_MAX_S = 60 * 60;
const CLOCK_SKEW_MS = 5000;
const TAIL_BYTES = 16 * 1024;
const FLUSH_MS = 250;
const KILL_GRACE_MS = 5000;
const LIST_MAX = 20;
const LIST_AGE_MS = 24 * 60 * 60 * 1000;
const ADDRESS = /^[a-z0-9-]{1,24}#[a-f0-9]{16}$/;
// Control, format, separator and default-ignorable characters other than tab, newline and space: they hide or fake bytes.
const HIDDEN = /(?![\t\n ])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u;
// More blanks in a row than this can push the rest of a wrapped line out of the card's view.
const BLANK_RUN = /[ \t]{65}/;
// The UI server's own variables; a script gets the rest of its environment.
const SERVER_ENV = /^(TEMMO_|NEXT_|__NEXT|NODE_ENV$|NODE_OPTIONS$)/;
// The request fields the card shows; a stored request that no longer matches what was shown cannot run.
export const SHOWN = ["session", "cwd", "reason", "script", "sha256", "timeoutS", "createdAt", "expiresAt"];
export const FINAL = ["done", "lost", "rejected", "expired", "refused"];
// The wrapper records the script's exit status to a file, then exits the way the script did, so a server that
// restarted mid-run still learns the outcome. Arguments: $1 the script, $2 the exit file.
const WRAPPER = 'bash --noprofile --norc -c "$1"; code=$?; printf "%s\\n" "$code" > "$2.tmp" && mv -f "$2.tmp" "$2"; '
  + 'if [ "$code" -gt 128 ]; then trap - "$((code - 128))" 2>/dev/null; kill -s "$((code - 128))" $$; fi; exit "$code"';

/** On when TEMMO_RUN_IN_TERMINAL=1, or defaults.json sets "runInTerminal": true and the variable is not 0. */
export function runInTerminalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TEMMO_RUN_IN_TERMINAL === "1") return true;
  if (env.TEMMO_RUN_IN_TERMINAL === "0") return false;
  return autoDefaults(env)?.runInTerminal === true;
}

/** False inside an OpenShell sandbox or a builder, where the tool is never offered. */
export const onHost = (env: NodeJS.ProcessEnv): boolean => !env.OPENSHELL_SANDBOX && !env.TEMMO_BUILDER && !env.TEMMO_SANDBOX_OUT;

export const sha256 = (script: string): string => createHash("sha256").update(script, "utf8").digest("hex");

/** Why a script cannot be shown byte for byte, or null. */
export function scriptProblem(script: unknown): string | null {
  if (typeof script !== "string" || !script.trim()) return "script must be non-empty text";
  if (!script.isWellFormed()) return "script must be valid Unicode";
  if (Buffer.byteLength(script, "utf8") > SCRIPT_MAX_BYTES) return `script exceeds ${SCRIPT_MAX_BYTES} bytes`;
  if (HIDDEN.test(script)) return "script contains control, bidi or zero-width characters the UI cannot show";
  if (BLANK_RUN.test(script)) return "script has a run of more than 64 blanks that could push text off screen";
  return null;
}

function cwdProblem(cwd: unknown): string | null {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd) || HIDDEN.test(cwd)) return "cwd must be an absolute path";
  try { if (!fs.statSync(cwd).isDirectory()) return "cwd is not a directory"; } catch { return "cwd does not exist"; }
  return null;
}

export const runRoot = (stateDir: string, project: string): string => path.join(stateDir, project, "run-terminal");
const dirOf = (stateDir: string, project: string, id: string) => path.join(runRoot(stateDir, project), id);
const auditFile = (stateDir: string) => path.join(stateDir, "run-terminal-audit.jsonl");

/** Appends one line to the audit log: every request, decision, refusal and finish. */
export function audit(stateDir: string, entry: Record<string, unknown>): void {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.appendFileSync(auditFile(stateDir), `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
}

/** Records a pending request for the operator to read; returns its id, hash and expiry. Throws on bad input or off the host. */
export function createRunRequest(cfg: RunCfg, { script, cwd, reason, timeoutS }: { script: string; cwd: string; reason: unknown; timeoutS?: unknown }, env: NodeJS.ProcessEnv = process.env, now: number = Date.now()) {
  if (!onHost(env)) throw new Error("run_in_terminal runs only on the host, not in a sandbox or builder");
  if (!runInTerminalEnabled(env)) throw new Error("run_in_terminal is off; set runInTerminal in defaults.json");
  const problem = scriptProblem(script) || cwdProblem(cwd);
  if (problem) throw new Error(problem);
  if (typeof reason !== "string" || !reason.trim() || reason.length > REASON_MAX || HIDDEN.test(reason)) throw new Error(`reason must be 1 to ${REASON_MAX} printable characters`);
  const timeout = timeoutS === undefined ? TIMEOUT_DEFAULT_S : timeoutS;
  if (!Number.isInteger(timeout) || (timeout as number) < 1 || (timeout as number) > TIMEOUT_MAX_S) throw new Error(`timeout_s must be 1 to ${TIMEOUT_MAX_S}`);
  const session = `${cfg.peer}#${cfg.session}`;
  if (!ADDRESS.test(session)) throw new Error("Pass the session label supplied by the temmo hook");
  const ttl = Math.min(Number(env.TEMMO_RUN_TTL_S) || TTL_DEFAULT_S, TTL_MAX_S);
  const id = randomBytes(12).toString("hex");
  const request: RunRequest = { id, project: cfg.project, session, script, cwd, reason: reason.trim(), sha256: sha256(script), timeoutS: timeout as number, createdAt: now, expiresAt: now + ttl * 1000 };
  writeFileAtomic(path.join(dirOf(cfg.stateDir, cfg.project, id), "request.json"), `${JSON.stringify(request)}\n`);
  audit(cfg.stateDir, { event: "requested", id, project: cfg.project, session, sha256: request.sha256, cwd, timeoutS: timeout });
  return { id, status: "pending", sha256: request.sha256, expiresAt: new Date(request.expiresAt).toISOString() };
}

/**
 * The stored request, checked again: the file is writable by any same-user process, so its hash is recomputed and its
 * expiry is clamped to TTL_MAX_S after a creation time that is not in the future. Null when missing or malformed.
 */
export function readRunRequest(stateDir: string, project: string, id: string, now: number = Date.now()): RunRequest | null {
  if (!RUN_ID.test(id || "")) return null;
  const r = readJson<Json>(path.join(dirOf(stateDir, project, id), "request.json"));
  if (!r || r.id !== id || r.project !== project || !ADDRESS.test(r.session || "") || scriptProblem(r.script)) return null;
  if (typeof r.cwd !== "string" || !path.isAbsolute(r.cwd) || typeof r.reason !== "string") return null;
  if (!Number.isFinite(r.createdAt) || r.createdAt > now + CLOCK_SKEW_MS || !Number.isInteger(r.timeoutS) || r.timeoutS < 1 || r.timeoutS > TIMEOUT_MAX_S) return null;
  const expiresAt = Math.min(Number(r.expiresAt) || 0, r.createdAt + TTL_MAX_S * 1000);
  return { id, project, session: r.session, script: r.script, cwd: r.cwd, reason: r.reason.slice(0, REASON_MAX), sha256: sha256(r.script), timeoutS: r.timeoutS, createdAt: r.createdAt, expiresAt };
}

// Claims the request for one decision; false when another decision got there first.
function claim(stateDir: string, project: string, id: string, record: Record<string, unknown>): boolean {
  try {
    fs.writeFileSync(path.join(dirOf(stateDir, project, id), "decision.json"), `${JSON.stringify(record)}\n`, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

const readDecision = (stateDir: string, project: string, id: string) => readJson<Json>(path.join(dirOf(stateDir, project, id), "decision.json"));
const writeResult = (stateDir: string, project: string, id: string, result: Record<string, unknown>) => writeFileAtomic(path.join(dirOf(stateDir, project, id), "result.json"), `${JSON.stringify(result)}\n`);

/** Closes an unanswered request whose expiry passed, once, so later reads and clicks see "expired". */
function expireIfDue(request: RunRequest, stateDir: string, now: number): boolean {
  if (now <= request.expiresAt) return false;
  if (claim(stateDir, request.project, request.id, { decision: "expired", at: now })) {
    audit(stateDir, { event: "expired", id: request.id, project: request.project, session: request.session, sha256: request.sha256 });
  }
  return true;
}

/** Closes an undecided request as refused, once, with an audit line; false when it was already decided. */
export function closeRun(stateDir: string, project: string, id: string, why: string, by: string = "operator"): boolean {
  if (!claim(stateDir, project, id, { decision: "refused", why, by, at: Date.now() })) return false;
  audit(stateDir, { event: "refused", id, project, by, why });
  return true;
}

/**
 * Settles runs a previous UI server left at running: one whose script finished records its exit, one still running
 * (its scope outlived the server) is followed again, and one whose process is gone without an exit is lost.
 */
export function recoverRuns(stateDir: string, project: string, onUpdate: Update = () => {}, now: number = Date.now()): void {
  for (const request of listRunRequests(stateDir, project, now).filter((item) => item.status === "running")) {
    const result = readJson<Json>(path.join(dirOf(stateDir, project, request.id), "result.json")) || {};
    const by = readDecision(stateDir, project, request.id)?.by || "operator";
    if (exitOf(stateDir, request) || alive(result.pid, request.id)) {
      follow(stateDir, request, by, onUpdate, { pid: result.pid, startedAt: Number(result.startedAt) || now, unit: result.unit });
      continue;
    }
    writeResult(stateDir, project, request.id, { ...result, ...tails(stateDir, request), status: "lost", lostAt: now });
    audit(stateDir, { event: "lost", id: request.id, project, session: request.session, sha256: request.sha256 });
  }
}

/** Status and result of a request: pending, running, done, lost, rejected, expired or refused. */
export function runStatus(stateDir: string, project: string, id: string, now: number = Date.now()): RunStatus {
  const request = readRunRequest(stateDir, project, id, now);
  if (!request) throw new Error(`No run request ${id}`);
  let decision = readDecision(stateDir, project, id);
  if (!decision && expireIfDue(request, stateDir, now)) decision = readDecision(stateDir, project, id);
  const base = { id, sha256: request.sha256, expiresAt: new Date(request.expiresAt).toISOString() };
  if (!decision) return { ...base, status: "pending" };
  if (decision.decision === "run") {
    const result = readJson<Json>(path.join(dirOf(stateDir, project, id), "result.json")) || { status: "running" };
    return { ...base, ...result, status: ["done", "lost"].includes(result.status) ? result.status : "running", by: decision.by };
  }
  // oxlint-disable-next-line quality/no-known-value-widening -- looked up by the stored decision
  const status = ({ reject: "rejected", expired: "expired", refused: "refused" } as Record<string, string | undefined>)[decision.decision] || "refused";
  return { ...base, status, ...(decision.by ? { by: decision.by } : {}), ...(decision.why ? { why: decision.why } : {}) };
}

/** Polls the request until it reaches a final state, the deadline passes, or the signal aborts. */
export async function waitForRun(cfg: RunCfg, id: string, seconds: number = 25, signal?: AbortSignal): Promise<RunStatus> {
  const deadline = Date.now() + Math.max(0, Math.min(45, seconds)) * 1000;
  for (;;) {
    const status = runStatus(cfg.stateDir, cfg.project, id);
    if (FINAL.includes(status.status) || Date.now() >= deadline || signal?.aborted) return status;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Recent requests of a project, newest first, with status and script for the UI. */
export function listRunRequests(stateDir: string, project: string, now: number = Date.now()) {
  let ids: string[];
  try { ids = fs.readdirSync(runRoot(stateDir, project)).filter((id) => RUN_ID.test(id)); } catch { return []; }
  const out: Array<RunRequest & RunStatus & { expiresAt: number }> = [];
  for (const id of ids) {
    const request = readRunRequest(stateDir, project, id, now);
    if (!request || now - request.createdAt > LIST_AGE_MS) continue;
    out.push({ ...request, ...runStatus(stateDir, project, id, now), expiresAt: request.expiresAt } as RunRequest & RunStatus & { expiresAt: number });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, LIST_MAX);
}

/** The sessions with a run request still waiting for a click (pending and not yet expired): their threads show Needs you. */
export function runWaitingSessions(stateDir: string, project: string, now: number = Date.now()): Set<string> {
  return new Set(listRunRequests(stateDir, project, now).filter(request => request.status === "pending" && request.expiresAt > now).map(request => request.session));
}

/**
 * The operator's decision from the UI server. Run executes the stored bytes only when their recomputed sha256 equals
 * the hash the browser computed from what it showed, and, given the pinned fields the UI first showed, only when the
 * stored request still matches them; a mismatch closes the request. Returns the status at once; onUpdate fires once the run starts, as
 * output arrives and when the script ends.
 */
export function decideRun({ stateDir, project, id, decision, sha256: shown, pinned, by = "operator", onUpdate = () => {}, env = process.env, now = Date.now() }: {
  stateDir: string; project: string; id: string; decision: unknown; sha256?: unknown; pinned?: Json; by?: string; onUpdate?: Update; env?: NodeJS.ProcessEnv; now?: number;
}): RunDecision {
  const request = readRunRequest(stateDir, project, id, now);
  const fields = { id, project, session: request?.session, sha256: request?.sha256, by };
  const refuse = (why: string, status = 409, close = false): never => {
    // The request folder watch sees no write inside a request's own folder, so a closed card is pushed here.
    if (close && request && claim(stateDir, project, id, { decision: "refused", why, by, at: now })) onUpdate();
    audit(stateDir, { event: "refused", ...fields, why });
    const error: Error & { status?: number } = new Error(`Run refused: ${why}`);
    error.status = status;
    throw error;
  };
  if (!request) return refuse("unknown request", 404);
  if (!["run", "reject"].includes(decision as string)) refuse("unknown decision", 400);
  if (readDecision(stateDir, project, id)) refuse("already decided");
  if (expireIfDue(request, stateDir, now)) refuse("expired");
  if (decision === "reject") {
    if (!claim(stateDir, project, id, { decision: "reject", by, at: now })) refuse("already decided");
    audit(stateDir, { event: "rejected", ...fields, decision });
    onUpdate();
    return { id, status: "rejected" };
  }
  if (pinned && SHOWN.some((key) => pinned[key] !== request[key as keyof RunRequest])) refuse("the request changed after it was shown", 409, true);
  if (typeof shown !== "string" || shown !== request.sha256) refuse("the script hash does not match what was shown", 409, true);
  const problem = cwdProblem(request.cwd);
  if (problem) refuse(problem, 409, true);
  if (!claim(stateDir, project, id, { decision: "run", by, at: now })) refuse("already decided");
  audit(stateDir, { event: "run", ...fields, decision, cwd: request.cwd, script: request.script });
  execute(stateDir, request, by, onUpdate, env);
  // The folder watch cannot see result.json, so push the running card now rather than at the first output or the exit.
  onUpdate();
  return { id, status: "running" };
}

const logFile = (stateDir: string, request: RunRequest, key: "stdout" | "stderr") => path.join(dirOf(stateDir, request.project, request.id), `${key}.log`);
const exitFile = (stateDir: string, request: RunRequest) => path.join(dirOf(stateDir, request.project, request.id), "exit");

/** The last TAIL_BYTES of a log file, "" when it is missing. */
function readTail(file: string): string {
  let fd: number;
  try { fd = fs.openSync(file, "r"); } catch { return ""; }
  try {
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

const tails = (stateDir: string, request: RunRequest) => ({ stdoutTail: readTail(logFile(stateDir, request, "stdout")), stderrTail: readTail(logFile(stateDir, request, "stderr")) });

/** The script's exit as the wrapper recorded it, or null before it ends. */
function exitOf(stateDir: string, request: RunRequest): { exitCode: number | null; signal: NodeJS.Signals | null } | null {
  let text: string;
  try { text = fs.readFileSync(exitFile(stateDir, request), "utf8").trim(); } catch { return null; }
  const code = Number(text);
  if (!/^\d+$/.test(text)) return { exitCode: null, signal: null };
  const signal = code > 128 ? (Object.entries(os.constants.signals).find(([, number]) => number === code - 128)?.[0] as NodeJS.Signals | undefined) : undefined;
  return signal ? { exitCode: null, signal } : { exitCode: code, signal: null };
}

/** True while pid is this run's wrapper: the process exists and its command line names the run's folder. */
function alive(pid: unknown, id: string): boolean {
  if (!Number.isInteger(pid) || (pid as number) < 2) return false;
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(`/${id}/exit`); } catch { return false; }
}

/**
 * The command that starts the wrapper. Under systemd the run gets its own transient scope, so a restart of the UI
 * service (which kills the service's control group) leaves it running; TEMMO_RUN_SCOPE=0 turns that off.
 */
function launcher(stateDir: string, request: RunRequest, env: NodeJS.ProcessEnv) {
  const args = ["--noprofile", "--norc", "-c", WRAPPER, "temmo-run", request.script, exitFile(stateDir, request)];
  const systemdRun = env.INVOCATION_ID && env.TEMMO_RUN_SCOPE !== "0" ? findOnPath("systemd-run", env.PATH) : "";
  if (!systemdRun) return { file: "bash", args, unit: undefined };
  const unit = `temmo-run-${request.id}`;
  return { file: systemdRun, args: ["--user", "--scope", "--quiet", "--collect", `--unit=${unit}`, "--", "bash", ...args], unit };
}

function findOnPath(name: string, pathEnv: string | undefined): string {
  for (const dir of (pathEnv || "").split(path.delimiter).filter(Boolean)) {
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); return file; } catch { /* not here */ }
  }
  return "";
}

/**
 * The script's environment: the server's minus its own variables, with this node's folder and ~/.local/bin put in
 * front of PATH when missing, because the UI service unit sets no PATH and a script calling node or temmo exits 127.
 */
export function scriptEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = Object.fromEntries(Object.entries(env).filter(([name]) => !SERVER_ENV.test(name)));
  const dirs = (out.PATH || "").split(path.delimiter).filter(Boolean);
  const add = [path.dirname(process.execPath), path.join(out.HOME || os.homedir(), ".local", "bin")].filter((dir) => !dirs.includes(dir));
  return { ...out, PATH: [...new Set(add), ...dirs].join(path.delimiter) };
}

// Runs the request's script with bash in its cwd, as this process's user without its own variables. Output goes to
// files in the run's folder, not pipes, so the script keeps writing when the server that started it exits.
function execute(stateDir: string, request: RunRequest, by: string, onUpdate: Update, env: NodeJS.ProcessEnv): void {
  const startedAt = Date.now();
  const out = fs.openSync(logFile(stateDir, request, "stdout"), "w", 0o600);
  const err = fs.openSync(logFile(stateDir, request, "stderr"), "w", 0o600);
  const { file, args, unit } = launcher(stateDir, request, env);
  let child: ChildProcess;
  try {
    child = spawn(file, args, { cwd: request.cwd, env: scriptEnv(env), stdio: ["ignore", out, err], detached: true });
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
  follow(stateDir, request, by, onUpdate, { pid: child.pid, startedAt, unit }, child);
}

/**
 * Tracks a started run until it ends: refreshes the output tails while it runs, kills its process group at the
 * timeout, and writes the final result. child is set when this server started the run; an adopted run is polled.
 */
function follow(stateDir: string, request: RunRequest, by: string, onUpdate: Update, run: { pid?: number; startedAt: number; unit?: string }, child?: ChildProcess): void {
  const { pid, startedAt, unit } = run;
  let timedOut = false;
  let finished = false;
  let shown = "";
  const result = (extra: Json) => ({ status: "running", startedAt, ...(pid ? { pid } : {}), ...(unit ? { unit } : {}), ...tails(stateDir, request), ...extra });
  const refresh = () => {
    const current = result({});
    const key = current.stdoutTail + "\0" + current.stderrTail;
    if (key === shown) return;
    shown = key;
    writeResult(stateDir, request.project, request.id, current);
    onUpdate();
  };
  const kill = (signal: NodeJS.Signals) => { try { if (pid) process.kill(-pid, signal); } catch { /* the group already exited */ } };
  const finish = (exitCode: number | null, signal: NodeJS.Signals | null, error: string | undefined) => {
    if (finished) return;
    finished = true;
    clearInterval(poll);
    clearTimeout(timer);
    const finishedAt = Date.now();
    const done = result({ status: "done", exitCode, signal, timedOut, finishedAt, durationMs: finishedAt - startedAt, ...(error ? { error } : {}) });
    writeResult(stateDir, request.project, request.id, done);
    audit(stateDir, { event: "finished", id: request.id, project: request.project, session: request.session, sha256: request.sha256, by, exitCode, signal, timedOut, durationMs: done.durationMs });
    onUpdate();
  };
  const initial = result({});
  shown = initial.stdoutTail + "\0" + initial.stderrTail;
  writeResult(stateDir, request.project, request.id, initial);
  const poll = setInterval(() => {
    if (!child) {
      const exit = exitOf(stateDir, request);
      if (exit) return finish(exit.exitCode, exit.signal, undefined);
      if (!alive(pid, request.id)) return timedOut ? finish(null, "SIGTERM", undefined) : lost();
    }
    refresh();
  }, FLUSH_MS);
  const timer = setTimeout(() => {
    timedOut = true;
    kill("SIGTERM");
    setTimeout(() => kill("SIGKILL"), KILL_GRACE_MS).unref();
  }, Math.max(0, startedAt + request.timeoutS * 1000 - Date.now()));
  // An adopted run that vanished without an exit record died outside this server: it is lost, as before.
  const lost = () => {
    finished = true;
    clearInterval(poll);
    clearTimeout(timer);
    writeResult(stateDir, request.project, request.id, result({ status: "lost", lostAt: Date.now() }));
    audit(stateDir, { event: "lost", id: request.id, project: request.project, session: request.session, sha256: request.sha256 });
    onUpdate();
  };
  if (!child) {
    // An adopted run does not hold the server open, as a child it started does.
    poll.unref();
    timer.unref();
    return;
  }
  child.on("error", (error) => finish(null, null, error.message));
  child.on("close", (code, signal) => finish(code, signal, undefined));
}
