/**
 * The product's names, and the aliases kept from its old name ai-collab (docs/rename.md).
 * Env: TEMMO_* is read first and AI_COLLAB_* is the fallback; applyEnvAliases folds the old names into the new
 * ones once per process, so call sites read TEMMO_* only. Dirs: the new XDG dir, or the old one while setup has
 * not yet moved it (setup leaves a symlink at the old path for sessions started before the rename).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// The wire names have no node dependency: the browser bundle reads them through lib/agui.ts.
export * from "./wire-names.ts";

export const PRODUCT = "Temmo";
export const NAME = "temmo";
/** The npm package; npm refused the bare name temmo as too close to existing packages. */
export const PACKAGE_NAME = "@temmo/cli";
export const LEGACY_NAME = "ai-collab";
export const ENV_PREFIX = "TEMMO_";
export const LEGACY_ENV_PREFIX = "AI_COLLAB_";
/** The CLI and the npm bin; `ai-collab` stays as a second bin running the same entry point. */
export const BINS = [NAME, LEGACY_NAME];
/** systemd user services by role: bus, ui, runner. */
export const SERVICE_ROLES = ["bus", "ui", "runner"] as const;
export type ServiceRole = typeof SERVICE_ROLES[number];
export const serviceName = (role: ServiceRole): string => `${NAME}-${role}`;
export const legacyServiceName = (role: ServiceRole): string => `${LEGACY_NAME}-${role}`;
/** The per-repo folder (memory, scripts, teams, factory policy); `.ai-collab` before the rename. */
export const REPO_DIR = ".temmo";
export const LEGACY_REPO_DIR = ".ai-collab";

/** A repo's folder: <root>/.temmo, or <root>/.ai-collab while only the old one exists (setup moves it). */
export function repoDir(root: string): string {
  const next = path.join(root, REPO_DIR);
  const old = path.join(root, LEGACY_REPO_DIR);
  return !existsSync(next) && existsSync(old) ? old : next;
}

/** Builder worktrees: <dir>/temmo-wt-<id>; builders started before the rename keep ai-collab-wt-<id>. */
export const WORKTREE_PREFIX = "temmo-wt-";
export const LEGACY_WORKTREE_PREFIX = "ai-collab-wt-";

/** A builder worktree under dir: temmo-wt-<id>, or ai-collab-wt-<id> while only the old one exists. */
export function worktreePath(dir: string, id: string): string {
  const next = path.join(dir, WORKTREE_PREFIX + id);
  const old = path.join(dir, LEGACY_WORKTREE_PREFIX + id);
  return !existsSync(next) && existsSync(old) ? old : next;
}

/** Where prune archives refs; refs written before the rename stay under the old namespace and are still read. */
export const ARCHIVE_NS = "refs/temmo/archive";
export const LEGACY_ARCHIVE_NS = "refs/ai-collab/archive";

// Bus topics keep the old prefix: they key stored history, and sessions started before the rename publish there.
export const TOPIC_PREFIX = "ai-collab-";

/** The systemd user unit dir: $XDG_CONFIG_HOME/systemd/user. */
export function unitsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(xdgBase("config", env), "systemd", "user");
}

/** The installed name of each service, in role order: temmo-<role>, or ai-collab-<role> while only that unit exists. */
export function installedServices(env: NodeJS.ProcessEnv = process.env, roles: readonly ServiceRole[] = SERVICE_ROLES): string[] {
  const dir = unitsDir(env);
  return roles.map((role) => {
    const next = serviceName(role);
    const old = legacyServiceName(role);
    return !existsSync(path.join(dir, `${next}.service`)) && existsSync(path.join(dir, `${old}.service`)) ? old : next;
  });
}

/** Whether an env key is one of ours, new or old name (child envs strip or pass both). */
export function isOwnEnvKey(key: string): boolean {
  return key.startsWith(ENV_PREFIX) || key.startsWith(LEGACY_ENV_PREFIX);
}

/** One setting by its bare name (`STATE_DIR`): TEMMO_<name>, else AI_COLLAB_<name>. */
export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return env[ENV_PREFIX + name] ?? env[LEGACY_ENV_PREFIX + name];
}

/**
 * Folds every AI_COLLAB_<name> into TEMMO_<name> (an existing TEMMO_<name> wins) and deletes the old key, so a
 * child built from this env never inherits a stale old name that a deleted new one would bring back. Returns env.
 */
export function applyEnvAliases(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  for (const key of Object.keys(env)) {
    if (!key.startsWith(LEGACY_ENV_PREFIX)) continue;
    const next = ENV_PREFIX + key.slice(LEGACY_ENV_PREFIX.length);
    if (env[next] === undefined) env[next] = env[key];
    delete env[key];
  }
  return env;
}

export type XdgKind = "config" | "state" | "data";
const XDG: Record<XdgKind, { var: string; rel: string[] }> = {
  config: { var: "XDG_CONFIG_HOME", rel: [".config"] },
  state: { var: "XDG_STATE_HOME", rel: [".local", "state"] },
  data: { var: "XDG_DATA_HOME", rel: [".local", "share"] },
};

// Every process folds the old env names in as soon as it loads this module; config.ts and each entry script import it.
applyEnvAliases(process.env);

/** The XDG base for a kind: $XDG_<KIND>_HOME, else its default under HOME. */
export function xdgBase(kind: XdgKind, env: NodeJS.ProcessEnv = process.env): string {
  const spec = XDG[kind];
  return env[spec.var] || path.join(env.HOME || homedir(), ...spec.rel);
}

/** The product dir under a base: <base>/temmo, or <base>/ai-collab while only the old one exists. */
export function productDir(base: string): string {
  const next = path.join(base, NAME);
  const old = path.join(base, LEGACY_NAME);
  return !existsSync(next) && existsSync(old) ? old : next;
}

/** <XDG base>/temmo for a kind, with the old-dir fallback of productDir. */
export function appDir(kind: XdgKind, env: NodeJS.ProcessEnv = process.env): string {
  return productDir(xdgBase(kind, env));
}

/** The old and new product dir for each XDG kind; setup moves old to new and links old to new. */
export function renamedDirs(env: NodeJS.ProcessEnv = process.env): { kind: XdgKind; from: string; to: string }[] {
  return (Object.keys(XDG) as XdgKind[]).map((kind) => ({ kind, from: path.join(xdgBase(kind, env), LEGACY_NAME), to: path.join(xdgBase(kind, env), NAME) }));
}
