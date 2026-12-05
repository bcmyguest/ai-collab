// The claim ledger and the landing the runner's OpenShell session adapters share: one sandbox per harness and project,
// landed on the host worktree and deleted when its last claim drops. The landing half moved out of runner/adapters/cursor.mjs.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  commitUncommitted, DEPS, destroyOwnedSandboxes, downloadTree, execArgv, OUT, runTool, SYNC_TIMEOUT_MS, TOOLS, uploadFile, uploadTree, whenSandboxReady, WORK,
} from "./sandbox.ts";
import type { Env, Run } from "./sandbox.ts";
import { listProjects, stateDir } from "./config.ts";

export type Log = (line: string) => void;
export type Exec = (name: string, command: string[]) => Promise<Run>;
/** How a landing prefixes its log lines and trails its commit of loose work. */
export type Landing = { label: string; trailer: string };
/** Which sessions hold each sandbox, and the /sandbox/work folder each one owns; the sandbox goes with the last claim. */
export type ClaimLedger = {
  /** workdir is the basename of the session's folder under WORK; a later claim by the same id without one keeps it. */
  claim(name: string, id: string, workdir?: string): void;
  holds(name: string, id: string): boolean;
  /** true when this dropped the last claim */
  drop(name: string, id: string): boolean;
  /** The WORK folders the live claims on a sandbox own. */
  workdirs(name: string): Set<string>;
};

const GIT_TIMEOUT_MS = 120_000;
const LOOSE_WORK_COMMIT = "chore(openshell): uncommitted work from a sandboxed session";

const real = (file: string) => { try { return file ? realpathSync(file) : ""; } catch { return ""; } };

// Runs git with a fixed argv; throws with its stderr on a non-zero exit.
async function git(cwd: string, args: string[], env: Env): Promise<string> {
  const out = await runTool("git", ["-C", cwd, ...args], { env, timeoutMs: GIT_TIMEOUT_MS });
  if (out.code !== 0) throw new Error(`git ${args[0]} failed: ${(out.stderr || "").trim() || `exit ${out.code}`}`);
  return out.stdout;
}

/**
 * Uploads a git work tree as a self-contained clone of its checked-out branch, so git works inside the sandbox:
 * a linked worktree's .git is a file pointing into the host repo, which the sandbox does not have (as lib/builder.ts).
 */
export async function uploadClone({ openshell, env, sandbox, cwd, remote }: {
  openshell: string; env: Env; sandbox: string; cwd: string; remote: string;
}): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-clone-"));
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
    const out = await runTool(openshell, ["sandbox", "upload", sandbox, `${clone}/`, `${remote.replace(/\/+$/, "")}/`, "--no-git-ignore"], { env, timeoutMs: SYNC_TIMEOUT_MS });
    if (out.code !== 0) throw new Error(`openshell sandbox upload failed: ${(out.stderr || "").trim() || `exit ${out.code}`}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Lands a sandbox clone's work on the host work tree the way builders do: loose changes become one commit, then the
// host fast-forwards to it. A branch that moved on the host keeps the download and says where it is: under the state
// dir, not tmp, because the sandbox (and its copy) goes when the last claim drops and a reboot clears tmp.
async function landClone({ openshell, env, sandbox, cwd, log, label, trailer }: {
  openshell: string; env: Env; sandbox: string; cwd: string; log: Log; label: string; trailer: string;
}): Promise<boolean> {
  const kept = join(stateDir(env), "sandbox-back");
  mkdirSync(kept, { recursive: true });
  const incoming = mkdtempSync(join(kept, `${basename(cwd)}-`));
  const back = join(incoming, basename(cwd));
  let keep = false;
  try {
    await downloadTree({ openshell, env, sandbox, remote: `${WORK}/${basename(cwd)}`, local: back });
    if (!existsSync(join(back, ".git"))) throw new Error("the downloaded workspace has no git repository");
    await commitUncommitted({ git: (repo, args) => git(repo, args, env), repo: back, message: LOOSE_WORK_COMMIT, trailer });
    // A count that fails (the host HEAD is not in the clone) is unknown, not zero: the ff-only merge below decides.
    const counted = await git(back, ["rev-list", "--count", "HEAD", "--not", (await git(cwd, ["rev-parse", "HEAD"], env)).trim()], env).catch(() => "");
    const ahead = counted.trim() === "" ? -1 : Number(counted.trim()) || 0;
    if (!ahead) return true;
    await git(cwd, ["fetch", "--quiet", back, "HEAD"], env);
    try {
      await git(cwd, ["merge", "--quiet", "--ff-only", "FETCH_HEAD"], env);
      log(`${label}: landed ${ahead > 0 ? `${ahead} commit(s)` : "the work"} from the sandbox on ${cwd}`);
    } catch (error) {
      keep = true;
      log(`${label}: could not fast-forward ${cwd}; the sandbox work is kept in ${back}: ${(error as Error).message}`);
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
export async function syncSandboxBack({ openshell, env, sandbox, cwd, log = () => {}, label = "cursor", trailer = "Assisted-by: Cursor:cursor-agent" }: {
  openshell: string; env: Env; sandbox: string; cwd: string; log?: Log; label?: string; trailer?: string;
}): Promise<boolean> {
  try {
    if (existsSync(join(cwd, ".git"))) return await landClone({ openshell, env, sandbox, cwd, log, label, trailer });
    await downloadTree({ openshell, env, sandbox, remote: `${WORK}/${basename(cwd)}`, local: cwd });
    return true;
  } catch (error) {
    log(`${label}: could not copy edits back from the sandbox: ${(error as Error).message}`);
    return false;
  }
}

/** The claim ledger: which sessions hold each sandbox; the sandbox goes with the last claim. */
export function createClaimLedger(): ClaimLedger {
  const claims = new Map<string, Map<string, string>>();
  return {
    claim(name, id, workdir) {
      const held = claims.get(name) ?? new Map<string, string>();
      held.set(id, workdir || held.get(id) || "");
      claims.set(name, held);
    },
    holds: (name, id) => claims.get(name)?.has(id) === true,
    drop(name, id) {
      const held = claims.get(name);
      if (!held?.delete(id)) return false;
      if (held.size) return false;
      claims.delete(name);
      return true;
    },
    workdirs: (name) => new Set([...(claims.get(name)?.values() ?? [])].filter(Boolean)),
  };
}

/** The folder name a session's worktree gets under WORK; "" for a path that names no folder. */
export const workdirName = (cwd: string): string => {
  const name = cwd ? basename(cwd) : "";
  return name && !name.startsWith(".") ? name : "";
};

/** Deletes a landed session's copy and its fetch marker from the shared sandbox; never throws. */
async function removeWork(a: { exec: Exec; sandbox: string; name: string; log: Log; label: string }): Promise<boolean> {
  const out = await a.exec(a.sandbox, ["rm", "-rf", `${WORK}/${a.name}`, `${WORK}/.fetched/${a.name}`]).catch((error: Error) => ({ code: 1, stdout: "", stderr: error.message }));
  if (out.code === 0) a.log(`${a.label}: removed ${WORK}/${a.name} from ${a.sandbox} after landing it`);
  else a.log(`${a.label}: could not remove ${WORK}/${a.name} from ${a.sandbox}: ${(out.stderr || "").trim() || `exit ${out.code}`}`);
  return out.code === 0;
}

// Lists each folder under WORK as name, clean|dirty|nogit|error, HEAD. Dot folders (.fetched, .fetch) are not sessions.
const LIST_WORK = 'export GIT_EXEC_PATH="$2" LD_LIBRARY_PATH="$3"; for d in "$1"/*/; do d="${d%/}"; [ -d "$d" ] && [ ! -L "$d" ] || continue; n="${d##*/}";'
  + ' if [ ! -e "$d/.git" ]; then printf "%s\tnogit\t\n" "$n"; continue; fi;'
  + ' s=$("$4" -C "$d" status --porcelain 2>/dev/null) || { printf "%s\terror\t\n" "$n"; continue; };'
  + ' h=$("$4" -C "$d" rev-parse --verify -q HEAD 2>/dev/null) || h=""; if [ -n "$s" ]; then c=dirty; else c=clean; fi; printf "%s\t%s\t%s\n" "$n" "$c" "$h"; done';

/**
 * The folders under WORK that no live claim owns, each with why it must stay ("" when it may go): a folder may go only
 * when its clone is clean (no changed tracked files and no untracked ones; ignored files do not count) and its HEAD is a
 * commit the host repo has. A failed listing is an error, so a caller never takes it for an empty WORK.
 */
export async function unclaimedWork(a: {
  env: Env; exec: Exec; sandbox: string; owned: Set<string>; hostRepo: string;
}): Promise<{ work: { name: string; keep: string }[] } | { error: string }> {
  const listed = await a.exec(a.sandbox, ["sh", "-c", LIST_WORK, "sh", WORK, `${TOOLS}/git-core`, `${TOOLS}/lib`, `${TOOLS}/git-core/git`]);
  if (listed.code !== 0) return { error: listed.stderr.trim() || `exit ${listed.code}` };
  const work: { name: string; keep: string }[] = [];
  for (const line of listed.stdout.split("\n").filter(Boolean)) {
    const [name, state, head = ""] = line.split("\t");
    if (!workdirName(name) || a.owned.has(name)) continue;
    work.push({ name, keep: await keepReason(a, state, head) });
  }
  return { work };
}

async function keepReason(a: { env: Env; hostRepo: string }, state: string, head: string): Promise<string> {
  if (state !== "clean") return state === "dirty" ? "uncommitted changes" : state === "nogit" ? "not a git clone" : "git status failed";
  if (!/^[0-9a-f]{40,64}$/.test(head)) return "no HEAD commit";
  if (!a.hostRepo) return "no host repo to check its HEAD against";
  const known = await runTool("git", ["-C", a.hostRepo, "cat-file", "-e", `${head}^{commit}`], { env: a.env, timeoutMs: GIT_TIMEOUT_MS });
  return known.code !== 0 ? `HEAD ${head.slice(0, 8)} is not in ${a.hostRepo}` : "";
}

/**
 * Deletes the folders under WORK that no live claim owns, left by sessions whose release never removed them. A folder
 * goes only when its clone is clean (no changed tracked files and no untracked ones; ignored files do not count) and its HEAD is a commit the host repo has; the rest are kept and logged.
 */
export async function sweepWork(a: {
  env: Env; exec: Exec; sandbox: string; owned: Set<string>; hostRepo: string; log: Log; label: string;
}): Promise<{ removed: string[]; kept: string[] }> {
  const removed: string[] = [];
  const kept: string[] = [];
  const copies = await unclaimedWork(a);
  if ("error" in copies) {
    a.log(`${a.label}: could not list ${WORK} in ${a.sandbox}: ${copies.error}`);
    return { removed, kept };
  }
  for (const { name, keep } of copies.work) {
    if (keep) { kept.push(name); a.log(`${a.label}: kept ${WORK}/${name} in ${a.sandbox}: ${keep}`); continue; }
    if (await removeWork({ exec: a.exec, sandbox: a.sandbox, name, log: a.log, label: a.label })) removed.push(name);
  }
  if (removed.length || kept.length) a.log(`${a.label}: swept ${a.sandbox}: removed ${removed.length}, kept ${kept.length} unclaimed folder(s)`);
  return { removed, kept };
}

/** The host repo of a registered project, whose objects every one of its worktrees shares; "" when none is registered. */
export function projectRoot(env: Env, project: string): string {
  const found = listProjects(env).find((p: { project?: unknown; root?: unknown }) => p.project === project && typeof p.root === "string");
  return found ? String(found.root) : "";
}

/** Whether a restored record holds a session sandbox: openshell, not ended, addressed, and not a builder's (a builder settles its own work in lib/builder/settle.ts). */
export function claimableRecord(record: unknown): boolean {
  const r = record as { place?: unknown; status?: unknown; address?: unknown; builder?: unknown } | null | undefined;
  return r?.place === "openshell" && r.status !== "ended" && !!r.address && !r.builder;
}

/** `openshell sandbox exec` with no workdir and no env: the probe both adapters run. */
export function makeExec(openshell: string, env: Env): Exec {
  return (name, command) => runTool(openshell, execArgv({ openshell, sandbox: name, command }).slice(1), { env });
}

/** Uploads the harness binary when `test -x bin` fails, renaming it to the launcher path. */
export async function ensureSandboxBinary(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; local: string; remoteDir: string; bin: string; harnessName: string; pollMs?: number;
}): Promise<void> {
  if ((await a.exec(a.sandbox, ["test", "-x", a.bin])).code === 0) return;
  // Right after a gateway restart the sandbox exists but refuses uploads until it is ready.
  await whenSandboxReady(() => uploadFile({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, local: a.local, remoteDir: a.remoteDir }), { pollMs: a.pollMs });
  if (basename(a.local) !== basename(a.bin)) {
    const moved = await a.exec(a.sandbox, ["mv", `${a.remoteDir}/${basename(a.local)}`, a.bin]);
    if (moved.code !== 0) throw new Error(`could not install ${a.harnessName} in ${a.sandbox}: ${moved.stderr.trim()}`);
  }
}

/** Links the worktree's node_modules into the sandbox clone, uploading it once per package-lock.json content. */
export async function linkDeps(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; workdir: string;
}): Promise<void> {
  const local = real(join(a.cwd, "node_modules"));
  const lock = join(a.cwd, "package-lock.json");
  if (!local || !existsSync(lock)) return;
  const remote = `${DEPS}/${createHash("sha256").update(readFileSync(lock)).digest("hex").slice(0, 16)}`;
  if ((await a.exec(a.sandbox, ["test", "-d", `${remote}/${basename(local)}`])).code !== 0) {
    await uploadTree({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, local, remote, gitIgnore: false });
  }
  // The repo's "node_modules/" pattern does not ignore a symlink, so the clone's own exclude file does.
  const linked = await a.exec(a.sandbox, ["sh", "-c", 'ln -sfn "$1" "$2/node_modules" && grep -qx node_modules "$2/.git/info/exclude" 2>/dev/null || { mkdir -p "$2/.git/info" && echo node_modules >> "$2/.git/info/exclude"; }', "sh", `${remote}/${basename(local)}`, a.workdir]);
  if (linked.code !== 0) throw new Error(`could not link node_modules in ${a.sandbox}: ${linked.stderr.trim()}`);
}

/**
 * Lands the sandbox clone's commits on the host worktree without downloading the clone (a clone with its history runs to
 * gigabytes): one git bundle of what is new since the host HEAD travels alone. Uncommitted work stays in the sandbox.
 * Returns how many commits landed; throws when the host worktree moved on or cannot fast-forward.
 * Lands on one worktree run one at a time: the turn-end land and request_pr's land can overlap, and two git fetches and
 * merges into one worktree race. A later land finds the earlier one's commits already there.
 */
export function landCommits(a: LandArgs): Promise<number> {
  const prior = landsInFlight.get(a.cwd) ?? Promise.resolve();
  const landed = prior.then(() => landCommitsNow(a));
  const tail = landed.then(() => undefined, () => undefined);
  landsInFlight.set(a.cwd, tail);
  void tail.then(() => { if (landsInFlight.get(a.cwd) === tail) landsInFlight.delete(a.cwd); });
  return landed;
}

type LandArgs = { openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; log: Log; landing: Landing };
const landsInFlight = new Map<string, Promise<void>>();

async function landCommitsNow(a: LandArgs): Promise<number> {
  const base = (await git(a.cwd, ["rev-parse", "HEAD"], a.env)).trim();
  const repo = `${WORK}/${basename(a.cwd)}`;
  const sandboxGit = `${TOOLS}/bin/git`;
  const counted = await a.exec(a.sandbox, [sandboxGit, "-C", repo, "rev-list", "--count", `${base}..HEAD`]);
  if (counted.code !== 0) throw new Error(`the sandbox clone does not have the host's ${base.slice(0, 8)}: ${counted.stderr.trim() || `exit ${counted.code}`}`);
  const ahead = Number(counted.stdout.trim()) || 0;
  if (!ahead) return 0;
  // One sandbox serves every session of the project, so each worktree bundles into its own folder.
  const remote = `${OUT}/land/${basename(a.cwd)}`;
  // bundle runs git-pack-objects, which the uploaded git finds through the tool env that exec does not pass.
  const made = await a.exec(a.sandbox, ["sh", "-c", 'export GIT_EXEC_PATH="$5" LD_LIBRARY_PATH="$6"; rm -rf "$1" && mkdir -p "$1" && "$2" -C "$3" bundle create "$1/land.bundle" "$4..HEAD"', "sh", remote, sandboxGit, repo, base, `${TOOLS}/git-core`, `${TOOLS}/lib`]);
  if (made.code !== 0) throw new Error(`could not bundle the sandbox commits: ${made.stderr.trim() || `exit ${made.code}`}`);
  const incoming = mkdtempSync(join(tmpdir(), "temmo-sandbox-land-"));
  try {
    await downloadTree({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, remote, local: incoming });
    await git(a.cwd, ["fetch", "--quiet", join(incoming, "land.bundle"), "HEAD"], a.env);
    await git(a.cwd, ["merge", "--quiet", "--ff-only", "FETCH_HEAD"], a.env);
    a.log(`${a.landing.label}: landed ${ahead} commit(s) from the sandbox on ${a.cwd}`);
    return ahead;
  } finally {
    rmSync(incoming, { recursive: true, force: true });
    await a.exec(a.sandbox, ["rm", "-rf", remote]).catch(() => undefined);
  }
}

/**
 * Brings origin into the sandbox clone, which has no remote of its own (the reverse of landCommits): the host worktree
 * fetches origin, bundles the ref down to what the clone already has, and the clone updates its own
 * refs/remotes/origin/<ref>. A marker file in the sandbox remembers the last sha delivered per ref, so the first fetch
 * of a ref ships it whole and later ones carry only the new commits. Returns the sha and the commit count carried.
 */
export async function fetchIntoSandbox(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; log: Log; ref: string;
}): Promise<{ sha: string; count: number }> {
  const ref = a.ref;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) || ref.includes("..")) throw new Error(`invalid ref: ${ref}`);
  await git(a.cwd, ["fetch", "--quiet", "origin", `+refs/heads/${ref}:refs/remotes/origin/${ref}`], a.env);
  const sha = (await git(a.cwd, ["rev-parse", `refs/remotes/origin/${ref}`], a.env)).trim();
  const repo = `${WORK}/${basename(a.cwd)}`;
  const sandboxGit = `${TOOLS}/bin/git`;
  // Per clone: clones of other worktrees share the sandbox and its WORK folder.
  const marker = `${WORK}/.fetched/${basename(a.cwd)}/${ref.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  const have = await a.exec(a.sandbox, ["cat", marker]);
  const since = /^[a-f0-9]{40}$/.test(have.stdout.trim()) ? have.stdout.trim() : "";
  // A shared history lets the bundle carry only what the clone lacks; a force-push or the first fetch ships the ref whole.
  if (since === sha) {
    a.log(`origin/${ref} ${sha.slice(0, 8)} is already in ${a.sandbox}`);
    return { sha, count: 0 };
  }
  const ancestor = since !== "" && (await runTool("git", ["-C", a.cwd, "merge-base", "--is-ancestor", since, sha], { env: a.env })).code === 0;
  const count = Number((await git(a.cwd, ["rev-list", "--count", ancestor ? `${since}..${sha}` : sha], a.env)).trim()) || 0;
  const dir = mkdtempSync(join(tmpdir(), "temmo-sandbox-fetch-"));
  const bundle = join(dir, "origin.bundle");
  try {
    await git(a.cwd, ["bundle", "create", bundle, ancestor ? `${since}..refs/remotes/origin/${ref}` : `refs/remotes/origin/${ref}`], a.env);
    await uploadFile({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, local: bundle, remoteDir: `${WORK}/.fetch` });
    // fetch runs git-fetch-pack and git-index-pack, which the uploaded git finds through the tool env that exec does not pass.
    const fetched = await a.exec(a.sandbox, ["sh", "-c",
      'export GIT_EXEC_PATH="$4" LD_LIBRARY_PATH="$5"; "$1" -C "$2" fetch --quiet --force "$3" "refs/remotes/origin/$6:refs/remotes/origin/$6" && mkdir -p "$(dirname "$7")" && printf "%s" "$8" > "$7"',
      "sh", sandboxGit, repo, `${WORK}/.fetch/origin.bundle`, `${TOOLS}/git-core`, `${TOOLS}/lib`, ref, marker, sha]);
    if (fetched.code !== 0) throw new Error(`could not fetch into the sandbox clone: ${fetched.stderr.trim() || `exit ${fetched.code}`}`);
    a.log(`fetched origin/${ref} ${sha.slice(0, 8)} (${count} commit(s)) into ${a.sandbox}`);
    return { sha, count };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await a.exec(a.sandbox, ["rm", "-f", `${WORK}/.fetch/origin.bundle`]).catch(() => undefined);
  }
}

/**
 * Lands the sandbox's work on the host worktree. By default it refuses uncommitted work in the sandbox clone first and
 * copies the clone (land finish, close). With commitsOnly it lands just the commits, whatever is uncommitted (a turn's end), and
 * returns how many landed.
 */
export async function syncBackWork(a: {
  openshell: string; env: Env; exec: Exec; sandbox: string; cwd: string; log: Log; landing: Landing; commitsOnly?: boolean;
}): Promise<number | void> {
  if (a.commitsOnly) return landCommits(a);
  const status = await a.exec(a.sandbox, [`${TOOLS}/bin/git`, "-C", `${WORK}/${basename(a.cwd)}`, "status", "--porcelain"]);
  if (status.code !== 0) throw new Error(`git status in the sandbox failed: ${status.stderr.trim() || `exit ${status.code}`}`);
  if (status.stdout.trim()) throw new Error("commit your work in the sandbox first");
  if (!(await syncSandboxBack({ openshell: a.openshell, env: a.env, sandbox: a.sandbox, cwd: a.cwd, log: a.log, label: a.landing.label, trailer: a.landing.trailer }))) {
    throw new Error("could not copy the sandbox commits to the host worktree");
  }
}

/**
 * Lands the session's work, drops its claim, and deletes its copy from the sandbox once it landed and no other claim owns it;
 * with the last claim it runs stopBox and deletes the sandbox. A copy whose landing failed stays.
 */
export async function releaseClaim(a: {
  openshell: string; env: Env; ledger: ClaimLedger;
  name: string; id: string; project: string; owner: string; cwd: string;
  log: Log; landing: Landing;
  exec?: Exec;
  forgetWork?: (cwd: string) => void;
  stopBox?: () => Promise<void>;
}): Promise<boolean> {
  if (!a.ledger.holds(a.name, a.id)) return true;
  let ok = true;
  if (a.cwd) ok = await syncSandboxBack({ openshell: a.openshell, env: a.env, sandbox: a.name, cwd: a.cwd, log: a.log, label: a.landing.label, trailer: a.landing.trailer });
  a.forgetWork?.(a.cwd);
  const last = a.ledger.drop(a.name, a.id);
  // The last claim deletes the whole sandbox below; before that, a landed copy no other session uses goes now.
  const work = workdirName(a.cwd);
  if (!last && ok && work && !a.ledger.workdirs(a.name).has(work)) {
    await removeWork({ exec: a.exec ?? makeExec(a.openshell, a.env), sandbox: a.name, name: work, log: a.log, label: a.landing.label });
  }
  if (!last) return ok;
  if (a.stopBox) await a.stopBox();
  const out = await destroyOwnedSandboxes({ openshell: a.openshell, env: a.env, project: a.project, kind: "session", owner: a.owner, log: a.log });
  if (!out.ok) a.log(`${a.landing.label}: could not delete sandbox ${a.name}: ${out.detail}`);
  return ok && out.ok;
}
