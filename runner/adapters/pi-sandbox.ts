// pi in OpenShell: the host's pi package tree uploaded into a per-project sandbox and run under the staged node over
// `openshell sandbox exec`, its agent dir holding the ai-collab mcp.json (lib/sandbox-app.ts), models.json and auth.json.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { APP_IN, builderPolicy, NTFY_HOST, PI_DIR } from "../../lib/builder/policy.ts";
import { PI_INSTALL, PI_PACKAGE } from "../../lib/pi.ts";
import { HOME_IN, uploadSecret } from "../../lib/sandbox.ts";
import { NODE_IN, PI_AGENT_IN } from "../../lib/sandbox-app.ts";
import { findExecutable } from "../../lib/sessions/scope.ts";
import { MANAGED_ENV } from "../../lib/subagent-guard.ts";
import { createCliSandbox } from "./cli-sandbox.ts";
import type { Install } from "./cli-sandbox.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- models.json and the policy are JSON
type Json = any;

/** The extension a sandboxed pi loads with -e: the staged app's copy. */
export const PI_EXTENSION_IN = `${APP_IN}/lib/pi-extension.mjs`;
// Host addresses a provider baseUrl may name; inside the sandbox they become host.openshell.internal.
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)$/;
// ai-collab variables a sandboxed pi keeps from the session env; secrets never.
const PI_PASS = /^AI_COLLAB_(PARENT|PROJECT)$/;
const LABEL = "pi";
const TRAILER = "Assisted-by: pi:pi";

/** The installed pi package dir holding file (a realpath under it), or "". */
function packageOf(file: string) {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    try { if (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name === PI_PACKAGE) return dir; } catch { /* up */ }
  }
  return "";
}

const real = (file: string) => { try { return file ? realpathSync(file) : ""; } catch { return ""; } };

/** The host pi package tree: AI_COLLAB_PI_TREE, else the package holding the `pi` on PATH, else the global one beside this node. */
export function piTree(env: NodeJS.ProcessEnv) {
  if (env.AI_COLLAB_PI_TREE) return env.AI_COLLAB_PI_TREE;
  // A version manager's shim (mise, asdf) resolves outside the package, so the global node_modules of the runner's node is next.
  return packageOf(real(findExecutable("pi", env.PATH ?? ""))) || [join(dirname(dirname(real(process.execPath))), "lib", "node_modules", PI_PACKAGE)].find((dir) => existsSync(join(dir, "package.json"))) || "";
}

/** The pi install a sandbox gets: the package tree under /sandbox/pi/<version>, run as `node <bin>` by the staged node. */
export function piInstall(env: NodeJS.ProcessEnv): Install {
  const tree = piTree(env);
  let pkg: Json = null;
  try { pkg = JSON.parse(readFileSync(join(tree, "package.json"), "utf8")); } catch { /* none */ }
  const binRel = typeof pkg?.bin === "string" ? pkg.bin : pkg?.bin?.pi;
  if (!tree || !binRel) throw new Error(`no pi install to upload into OpenShell; ${PI_INSTALL}, or set AI_COLLAB_PI_TREE to the package dir`);
  // A version per dir: an upgraded host pi lands beside the old one instead of being skipped.
  const dir = `${PI_DIR}/${pkg.version}`;
  const bin = `${dir}/${tree.split("/").pop()}/${binRel}`;
  return { local: tree, file: false, dir, bin, binaries: [NODE_IN], launch: [NODE_IN, bin] };
}

/** The host's pi models.json (PI_CODING_AGENT_DIR or ~/.pi/agent), or {} when absent or unreadable. */
export function hostPiModels(env: NodeJS.ProcessEnv, home = env.HOME || homedir()): Json {
  try { return JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "models.json"), "utf8")); } catch { return {}; }
}

/**
 * The sandbox's models.json from the host's: a provider baseUrl on a host loopback address points at host.openshell.internal.
 * `ports` lists those host ports and `hosts` the other provider hosts, for the policy.
 */
export function sandboxPiModels(host: Json) {
  const models = structuredClone(host ?? {});
  const ports = new Set<number>();
  const hosts = new Set<string>();
  for (const provider of Object.values<Json>(models.providers ?? {})) {
    if (typeof provider?.baseUrl !== "string") continue;
    let url: URL;
    try { url = new URL(provider.baseUrl); } catch { continue; }
    if (!LOOPBACK_HOST.test(url.hostname)) { hosts.add(url.hostname); continue; }
    ports.add(Number(url.port || (url.protocol === "https:" ? 443 : 80)));
    url.hostname = NTFY_HOST;
    provider.baseUrl = provider.baseUrl.endsWith("/") ? url.href : url.href.replace(/\/$/, "");
  }
  return { models, ports: [...ports].sort((a, b) => a - b), hosts: [...hosts].sort() };
}

/** The policy: the bus (builderPolicy) and each models.json provider (host ports through host.openshell.internal), for the staged node. */
export function piPolicy({ ports, hosts }: { ports: number[]; hosts: string[] }): Json {
  const policy = builderPolicy({ harness: "pi", binaries: [NODE_IN], packages: true });
  const endpoints = [
    ...ports.map((port) => ({ host: NTFY_HOST, port, protocol: "rest", access: "full" })),
    ...hosts.map((host) => ({ host, port: 443, protocol: "rest", access: "full" })),
  ];
  if (endpoints.length) policy.network_policies.pi_providers = { name: "pi-providers", endpoints, binaries: [{ path: NODE_IN }] };
  return policy;
}

/** The env a sandboxed pi runs with: the sandbox home and agent dir, no pi.dev startup traffic, and the owned and approval markers. */
export function piSandboxEnv(sessionEnv: Record<string, string | undefined>, { approvals, managed }: { approvals: string; managed: boolean }) {
  const kept = Object.entries(sessionEnv ?? {}).filter((pair): pair is [string, string] => typeof pair[1] === "string" && PI_PASS.test(pair[0]));
  return {
    ...Object.fromEntries(kept), HOME: HOME_IN, XDG_CONFIG_HOME: `${HOME_IN}/.config`, TMPDIR: "/tmp", PI_CODING_AGENT_DIR: PI_AGENT_IN, PI_OFFLINE: "1",
    AI_COLLAB_OWNED: "pi", [approvals]: "1", ...(managed ? { [MANAGED_ENV]: "1" } : {}),
  };
}

/** pi's sandbox host: its package tree in /sandbox/pi, its models.json and login, and its commits trailed as pi's. */
export function createPiSandbox({ env = process.env, install = piInstall }: { env?: NodeJS.ProcessEnv; install?: (env: NodeJS.ProcessEnv) => Install } = {}) {
  return createCliSandbox({
    env, harness: "pi", label: LABEL, trailer: TRAILER, install,
    policy: (_inst, home) => piPolicy(sandboxPiModels(hostPiModels(env, home))),
    // models.json may hold API keys, so it goes in as a secret; auth.json comes with the harness logins.
    stage: async (sandbox, home) => {
      const dir = mkdtempSync(join(tmpdir(), "ai-collab-pi-stage-"));
      try {
        writeFileSync(join(dir, "models.json"), `${JSON.stringify(sandboxPiModels(hostPiModels(env, home)).models, null, 2)}\n`, { mode: 0o600 });
        await uploadSecret({ openshell: env.AI_COLLAB_OPENSHELL_BIN || "openshell", env, sandbox, file: join(dir, "models.json"), remoteDir: PI_AGENT_IN, tmpPrefix: "ai-collab-pi-secret-" });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  });
}
