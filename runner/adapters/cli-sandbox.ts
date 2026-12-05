// Claude and Codex in OpenShell: the host CLI uploaded into a per-project sandbox and run over `openshell sandbox exec`.
// One sandbox per harness and project, shared by its sessions and deleted when the last one closes; each session's
// worktree is uploaded as a git clone and landed on the host worktree on close, as Cursor's and OpenCode's are.
import { spawn as nodeSpawn } from "node:child_process";
import type { ChildProcess, SpawnOptions as NodeSpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { builderPolicy, CLAUDE_DIR, CODEX_DIR } from "../../lib/builder/policy.ts";
import { sharedLibs, toolSources } from "../../lib/builder/stage.ts";
import {
  ensureSandbox, execArgv, executables, fileHash, harnessLogins, harnessSandboxName, HOME_IN, refreshSandboxPolicies, sandboxFileHash, sandboxLabels, uploadTree, uploadVerifiedSecret, whenSandboxReady, WORK,
} from "../../lib/sandbox.ts";
import {
  claimableRecord, createClaimLedger, ensureSandboxBinary, fetchIntoSandbox, linkDeps, makeExec, projectRoot, releaseClaim, sweepWork, syncBackWork, uploadClone, workdirName,
} from "../../lib/sandbox-claims.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { MANAGED_ENV } from "../../lib/subagent-guard.ts";
import { TOOL_ENV, uploadToolchain } from "../../lib/sandbox-tools.ts";
import { NODE_IN, uploadApp } from "../../lib/sandbox-app.ts";

export { stageToolchain, TOOL_ENV, uploadToolchain } from "../../lib/sandbox-tools.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- session records and SDK spawn options are JSON
type Json = any;
type Log = (line: string) => void;
/** What a sandbox gets of a host CLI: a file or a tree, where it goes, the launcher path inside, the binaries the policy names, and the argv prefix when bin is no executable. */
export type Install = { local: string; file: boolean; dir: string; bin: string; binaries: string[]; launch?: string[] };
type Box = { name: string; project: string; owner: string; bin: string; launch: string[]; uploaded: Set<string>; ready: Promise<void>; login: string };
type Spawn = (file: string, args: string[], options: NodeSpawnOptions) => ChildProcess;

export const CLAUDE_IN = `${CLAUDE_DIR}/claude`;
// The env a sandboxed CLI starts with; the host env never crosses, so no host path or secret reaches argv.
const BASE_ENV = { HOME: HOME_IN, XDG_CONFIG_HOME: `${HOME_IN}/.config`, TMPDIR: "/tmp" };
// Documented in code.claude.com/docs/en/env-vars; the policy allows only Claude's API hosts, so other traffic would hang.
const CLAUDE_QUIET = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", DISABLE_AUTOUPDATER: "1" };
// SDK and temmo variables a sandboxed Claude keeps from the env the SDK hands its spawner; secrets never.
const CLAUDE_PASS = /^(CLAUDE_CODE_|CLAUDE_AGENT_SDK_|TEMMO_(OWNED|PARENT|MANAGED)$)/;
const SECRET = /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL/;
const EXIT_WAIT_MS = 5_000;
const STDERR_LINE_MAX = 500;

const selfNote = (address: string) => `\n\n[temmo] Your address is ${address}; pass session "${address.split("#")[1]}" to temmo tools.`;

const real = (file: string) => { try { return file ? realpathSync(file) : ""; } catch { return ""; } };

/** The first send of a sandboxed session names its address, as a spawned child's brief does: no hook there supplies it. */
export function withSelfNote(handle: { send: (input: Json) => Promise<Json> }, address: string) {
  let noted = false;
  const label = address.split("#")[1];
  return async (input: Json) => {
    if (noted || String(input.text).includes(`session "${label}"`)) return handle.send(input);
    const sent = await handle.send({ ...input, text: input.text + selfNote(address) });
    noted = true;
    return sent;
  };
}

/** The Claude Code binary a sandbox gets: TEMMO_CLAUDE_BIN, else the SDK's bundled Linux binary, else `claude` on PATH. */
export function claudeInstall(env: NodeJS.ProcessEnv): Install {
  const local = env.TEMMO_CLAUDE_BIN || bundledClaude() || real(findExecutable("claude", env.PATH ?? ""));
  if (!local) throw new Error("no Claude Code binary to upload into OpenShell; set TEMMO_CLAUDE_BIN");
  return { local, file: true, dir: CLAUDE_DIR, bin: CLAUDE_IN, binaries: [CLAUDE_IN] };
}

// The native CLI the Agent SDK ships for this machine (glibc Linux, as the sandbox image is); the same version the SDK speaks.
function bundledClaude() {
  if (process.platform !== "linux") return "";
  try { return createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-linux-${process.arch}/claude`); } catch { return ""; }
}

/** The Codex install a sandbox gets: TEMMO_CODEX_TREE, else the release tree holding the host `codex` (bin/codex inside), as builders upload it. */
export function codexInstall(env: NodeJS.ProcessEnv): Install {
  const found = real(findExecutable("codex", env.PATH ?? ""));
  const tree = env.TEMMO_CODEX_TREE || (found ? dirname(dirname(found)) : "");
  if (!tree || !existsSync(join(tree, "bin", "codex"))) throw new Error("no Codex install to upload into OpenShell; set TEMMO_CODEX_TREE to a tree with bin/codex");
  const inTree = `${CODEX_DIR}/${basename(tree)}`;
  return { local: tree, file: false, dir: CODEX_DIR, bin: `${inTree}/bin/codex`, binaries: executables(join(tree, "bin")).map((f) => `${inTree}/bin/${f}`) };
}

/** The env a sandboxed Codex app-server runs with: the sandbox home and its CODEX_HOME, the owned marker, and the managed marker for a managed session. */
export function codexSandboxEnv(managed: boolean) {
  return { ...BASE_ENV, CODEX_HOME: `${HOME_IN}/.codex`, TEMMO_OWNED: "codex", ...(managed ? { [MANAGED_ENV]: "1" } : {}) };
}

/** The env a sandboxed Claude runs with: the SDK's own variables (no secrets), the sandbox home and the quiet switches. */
export function claudeSandboxEnv(sdkEnv: Record<string, string | undefined>) {
  const kept = Object.entries(sdkEnv).filter((pair): pair is [string, string] => typeof pair[1] === "string" && CLAUDE_PASS.test(pair[0]) && !SECRET.test(pair[0]));
  return { ...Object.fromEntries(kept), ...BASE_ENV, ...CLAUDE_QUIET };
}

/**
 * The SDK's spawnClaudeCodeProcess for a sandbox: the CLI argv the SDK built, run as `openshell sandbox exec` over stdio.
 * The SDK's cwd is the sandbox workdir. kill() also destroys the pipes, since the exec client may not be what holds them.
 */
export function claudeSpawner({ openshell, env, sandbox, workdir, log, spawn = nodeSpawn }: { openshell: string; env: NodeJS.ProcessEnv; sandbox: string; workdir: string; log: Log; spawn?: Spawn }) {
  const children = new Set<ChildProcess>();
  const spawner = (o: { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined>; signal?: AbortSignal }) => {
    const argv = execArgv({ openshell, sandbox, workdir: o.cwd || workdir, env: { ...claudeSandboxEnv(o.env), ...TOOL_ENV }, command: [CLAUDE_IN, ...o.args] });
    const child = spawn(argv[0], argv.slice(1), { env, stdio: ["pipe", "pipe", "pipe"], shell: false });
    const destroy = () => { for (const stream of [child.stdin, child.stdout, child.stderr]) if (stream && !stream.destroyed) stream.destroy(); };
    const kill = child.kill.bind(child);
    child.kill = (signal?: NodeJS.Signals | number) => { const ok = kill(signal); destroy(); return ok; };
    child.stdin?.on("error", () => {});
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => { for (const line of chunk.split("\n")) if (line.trim()) log(`claude: ${line.trimEnd().slice(0, STDERR_LINE_MAX)}`); });
    children.add(child);
    child.once("exit", () => children.delete(child));
    o.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
    return child;
  };
  // Waits up to EXIT_WAIT_MS for every CLI to exit after the SDK closed its stdin, then kills what is left.
  const stopped = async () => {
    await Promise.all([...children].map((child) => new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, EXIT_WAIT_MS);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
    })));
  };
  return { spawner, stopped };
}

/**
 * The per-project sandboxes one harness's runner sessions share; `install` names what to upload, `label` and `trailer` mark the landing.
 * `policy` replaces the builder policy for the install; `stage` uploads the harness's own config after the app.
 */
export function createCliSandbox({ env = process.env, harness, label, trailer, install, policy: policyFor, stage }: {
  env?: NodeJS.ProcessEnv; harness: "claude" | "codex" | "pi"; label: string; trailer: string; install: (env: NodeJS.ProcessEnv) => Install;
  policy?: (inst: Install, home: string) => Json; stage?: (sandbox: string, home: string, log: Log) => Promise<void>;
}) {
  const openshell = env.TEMMO_OPENSHELL_BIN || "openshell";
  const boxes = new Map<string, Box>(); // sandbox name -> its staged state, for this runner's lifetime
  const ledger = createClaimLedger(); // which sessions (and restored records) hold each sandbox
  const landing = { label, trailer };
  const ownerOf = (project: string) => `${harness}-${project}`;
  const exec = makeExec(openshell, env);

  // Creates or reuses the sandbox under the harness policy, uploads the CLI when missing, and the harness's own login.
  async function startBox(box: Box, home: string, log: Log) {
    const inst = install(env);
    const dir = mkdtempSync(join(tmpdir(), `temmo-${harness}-policy-`));
    try {
      const policy = join(dir, "policy.yaml");
      const body = policyFor ? policyFor(inst, home) : builderPolicy({ harness, binaries: inst.binaries, ntfyBinaries: [NODE_IN], packages: true });
      writeFileSync(policy, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
      await ensureSandbox({ openshell, env, name: box.name, policy, labels: sandboxLabels({ project: box.project, kind: "session", owner: box.owner }) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The CLI is a few hundred MB, so a sandbox that already has it keeps it.
    if (inst.file) {
      await ensureSandboxBinary({ openshell, env, exec, sandbox: box.name, local: inst.local, remoteDir: inst.dir, bin: inst.bin, harnessName: harness });
    } else if ((await exec(box.name, ["test", "-e", inst.bin])).code !== 0) {
      await whenSandboxReady(() => uploadTree({ openshell, env, sandbox: box.name, local: inst.local, remote: inst.dir, gitIgnore: false }));
    }
    await uploadToolchain({ openshell, env, sandbox: box.name, label, log });
    // The app and bus config, so the session's temmo MCP servers start under the staged node and reach the host bus.
    await uploadApp({ openshell, env, sandbox: box.name, project: box.project, harness });
    await stage?.(box.name, home, log);
    box.bin = inst.bin;
    box.launch = inst.launch ?? [inst.bin];
  }

  /**
   * Copies the harness login in when the host file changed since the last verified copy (a /login on the host) or the
   * sandbox copy is empty or gone; a copy that does not match the host file fails the open.
   */
  async function ensureLogin(box: Box, home: string) {
    for (const login of harnessLogins(env, home).filter((l) => l.harness === harness)) {
      const remote = `${login.remoteDir}/${basename(login.file)}`;
      if (box.login && box.login === fileHash(login.file) && await sandboxFileHash({ openshell, env, sandbox: box.name, file: remote }) === box.login) continue;
      box.login = await uploadVerifiedSecret({ openshell, env, sandbox: box.name, file: login.file, remoteDir: login.remoteDir, tmpPrefix: `temmo-${harness}-secret-`, what: `the ${harness} login` });
    }
  }

  async function boxFor(project: string, home: string, log: Log): Promise<Box> {
    const name = harnessSandboxName(harness, project);
    const known = boxes.get(name);
    if (known) { await known.ready; return known; }
    const box: Box = { name, project, owner: ownerOf(project), bin: "", launch: [], uploaded: new Set(), ready: Promise.resolve(), login: "" };
    boxes.set(name, box);
    box.ready = startBox(box, home, log);
    try {
      await box.ready;
    } catch (error) {
      if (boxes.get(name) === box) boxes.delete(name);
      throw error;
    }
    return box;
  }

  // Uploads a session's worktree as a clone under /sandbox/work; a resume keeps the one already there.
  async function stageWork(box: Box, cwd: string, keepExisting: boolean) {
    const workdir = `${WORK}/${basename(cwd)}`;
    if (box.uploaded.has(cwd)) return workdir;
    const present = keepExisting && (await exec(box.name, ["test", "-d", workdir])).code === 0;
    if (!present) {
      if (existsSync(join(cwd, ".git"))) await uploadClone({ openshell, env, sandbox: box.name, cwd, remote: WORK });
      else await uploadTree({ openshell, env, sandbox: box.name, local: cwd, remote: WORK });
    }
    await linkDeps({ openshell, env, exec, sandbox: box.name, cwd, workdir });
    box.uploaded.add(cwd);
    return workdir;
  }

  // Lands the session's work on its host worktree, drops its claim, and deletes the sandbox with the last claim.
  const releaseClaimFor = (name: string, id: string, project: string, cwd: string, log: Log) => releaseClaim({
    openshell, env, ledger, name, id, project, owner: ownerOf(project), cwd, log, landing, exec,
    forgetWork: (work: string) => { boxes.get(name)?.uploaded.delete(work); },
    stopBox: async () => { boxes.delete(name); },
  });

  async function sweepSandboxes(projects: string[], log: Log) {
    for (const project of projects) {
      const name = harnessSandboxName(harness, project);
      await sweepWork({ env, exec, sandbox: name, owned: ledger.workdirs(name), hostRepo: projectRoot(env, project), log, label })
        .catch((error: Error) => log(`${label}: could not sweep ${name}: ${error.message}`));
    }
  }

  return {
    openshell,
    /**
     * Claims the project's sandbox for one session, stages it and uploads the worktree. `id` is the session's claim (a
     * resume passes its address, which a restored record already holds); a failed open drops a new claim, a failed resume keeps it.
     */
    async open({ project, cwd, home = env.HOME || homedir(), log, id = randomUUID(), resume = false }: { project: string; cwd: string; home?: string; log: Log; id?: string; resume?: boolean }) {
      const name = harnessSandboxName(harness, project);
      ledger.claim(name, id, workdirName(cwd));
      let box: Box | undefined;
      try {
        box = await boxFor(project, home, log);
        await ensureLogin(box, home);
        const workdir = await stageWork(box, cwd, resume);
        const launch = box.launch;
        let closed = false;
        return {
          name, workdir,
          /** Argv that runs the CLI with args in the session's workdir. */
          argv: (args: string[], vars: Record<string, string>) => execArgv({ openshell, sandbox: name, workdir, env: { ...vars, ...TOOL_ENV }, command: [...launch, ...args] }),
          syncBack: (sessionLog: Log, opts?: { commitsOnly?: boolean }) => syncBackWork({ openshell, env, exec, sandbox: name, cwd, log: sessionLog, landing, ...opts }),
          fetchOrigin: (ref: string) => fetchIntoSandbox({ openshell, env, exec, sandbox: name, cwd, log, ref }),
          /** Lands the work and releases the claim once. */
          close: async (sessionLog: Log) => {
            if (closed) return true;
            closed = true;
            return releaseClaimFor(name, id, project, cwd, sessionLog);
          },
        };
      } catch (error) {
        if (!resume) await releaseClaimFor(name, id, project, box ? cwd : "", log);
        throw error;
      }
    },
    /**
     * A runner start replaces the policy on this harness's sandboxes that already exist, so a deploy reaches idle ones too,
     * and sweeps the worktree copies no claim owns out of them.
     */
    async reapplyPolicy(projects: string[], log: Log = () => {}) {
      const names = projects.map((project) => harnessSandboxName(harness, project));
      if (!names.length) return;
      const inst = install(env);
      const dir = mkdtempSync(join(tmpdir(), `temmo-${harness}-policy-`));
      try {
        const policy = join(dir, "policy.yaml");
        const body = policyFor ? policyFor(inst, env.HOME || homedir()) : builderPolicy({ harness, binaries: inst.binaries, ntfyBinaries: [NODE_IN], packages: true });
        writeFileSync(policy, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
        const present = await refreshSandboxPolicies({ openshell, env, names, policy });
        await sweepSandboxes(projects.filter((project) => present.includes(harnessSandboxName(harness, project))), log);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    /** A record restored after a runner restart holds its sandbox until it resumes or is released. */
    restore(record: Json) {
      if (!claimableRecord(record)) return;
      ledger.claim(harnessSandboxName(harness, record.project), record.address, workdirName(record.cwd || ""));
    },
    /** Ends a restored record that never resumed: lands its work and deletes the sandbox when no other session holds it. */
    release(record: Json) {
      if (!claimableRecord(record)) return Promise.resolve(true);
      return releaseClaimFor(harnessSandboxName(harness, record.project), record.address, record.project, record.cwd, () => {});
    },
  };
}

/** Claude Code's sandbox host: its binary in /sandbox/claude, its OAuth login, and its commits trailed as Claude's. */
export function createClaudeSandbox({ env = process.env, install = claudeInstall }: { env?: NodeJS.ProcessEnv; install?: (env: NodeJS.ProcessEnv) => Install } = {}) {
  return createCliSandbox({ env, harness: "claude", label: "claude", trailer: "Assisted-by: Claude:claude-code", install });
}

/** Codex's sandbox host: its release tree in /sandbox/codex, its login, and its commits trailed as Codex's. */
export function createCodexSandbox({ env = process.env, install = codexInstall }: { env?: NodeJS.ProcessEnv; install?: (env: NodeJS.ProcessEnv) => Install } = {}) {
  return createCliSandbox({ env, harness: "codex", label: "codex", trailer: "Assisted-by: Codex:codex", install });
}

export type CliSandbox = ReturnType<typeof createCliSandbox>;
export type CliBox = Awaited<ReturnType<CliSandbox["open"]>>;
