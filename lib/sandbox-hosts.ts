/**
 * Personal sandbox web hosts: `~/.config/ai-collab/sandbox-hosts.json`. Policy generation
 * merges these into every sandbox policy as a `personal` network rule; regenerating policy never
 * writes this file, so operator edits stay until they change the file (or the CLI).
 */
import path from "node:path";
import { configDir } from "./config.ts";
import { readJson, writeFileAtomic } from "./store.ts";

export const SANDBOX_HOSTS_FILE = "sandbox-hosts.json";

export type SandboxHost = { host: string; port: number };

// Hostname: labels of letters/digits/hyphen, optional trailing dot; port optional 1..65535.
const HOST_SPEC = /^(?<host>(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))\.?(?::(?<port>[1-9][0-9]{0,4}))?$/i;

/** Path of the personal hosts file under the config directory. */
export function sandboxHostsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(configDir(env), SANDBOX_HOSTS_FILE);
}

/** `host` or `host:port` as one SandboxHost, or an error string. */
export function parseHostSpec(spec: string): SandboxHost | { error: string } {
  const raw = spec.trim();
  if (!raw) return { error: "empty host" };
  if (/[\s/?#]/.test(raw) || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    return { error: `"${raw}" is not a host[:port]; use a hostname (and optional :port), not a URL` };
  }
  const match = HOST_SPEC.exec(raw);
  if (!match?.groups?.host) return { error: `"${raw}" is not a valid host[:port]` };
  const host = match.groups.host.toLowerCase().replace(/\.$/, "");
  const port = match.groups.port ? Number(match.groups.port) : 443;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: `"${raw}" has an invalid port` };
  return { host, port };
}

/** Stable string form of a host (port only when not 443). */
export function formatHostSpec({ host, port }: SandboxHost): string {
  return port === 443 ? host : `${host}:${port}`;
}

function keyOf(h: SandboxHost): string {
  return `${h.host}:${h.port}`;
}

/** Deduped, sorted hosts from mixed string/`SandboxHost` inputs; skips invalid strings. */
export function normalizeHosts(entries: Array<string | SandboxHost>): SandboxHost[] {
  const byKey = new Map<string, SandboxHost>();
  for (const entry of entries) {
    const parsed = typeof entry === "string" ? parseHostSpec(entry) : entry;
    if ("error" in parsed) continue;
    byKey.set(keyOf(parsed), parsed);
  }
  return [...byKey.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

/** Hosts from sandbox-hosts.json; missing or invalid file → []. Never creates the file. */
export function readSandboxHosts(env: NodeJS.ProcessEnv = process.env): SandboxHost[] {
  const value = readJson(sandboxHostsPath(env));
  const list = Array.isArray(value) ? value
    : value && typeof value === "object" && Array.isArray((value as { hosts?: unknown }).hosts)
      ? (value as { hosts: unknown[] }).hosts
      : [];
  return normalizeHosts(list.filter((h): h is string | SandboxHost => typeof h === "string" || (h != null && typeof h === "object")));
}

/** Writes `{ "hosts": [...] }` atomically; creates the config directory when needed. */
export function writeSandboxHosts(hosts: SandboxHost[], env: NodeJS.ProcessEnv = process.env): void {
  const normalized = normalizeHosts(hosts);
  writeFileAtomic(sandboxHostsPath(env), `${JSON.stringify({ hosts: normalized.map(formatHostSpec) }, null, 2)}\n`);
}

/** Adds host specs; returns the new list and what was added, or an error. */
export function addSandboxHosts(specs: string[], env: NodeJS.ProcessEnv = process.env): { hosts: SandboxHost[]; added: SandboxHost[] } | { error: string } {
  const parsed: SandboxHost[] = [];
  for (const spec of specs) {
    const one = parseHostSpec(spec);
    if ("error" in one) return { error: one.error };
    parsed.push(one);
  }
  const before = new Set(readSandboxHosts(env).map(keyOf));
  const hosts = normalizeHosts([...readSandboxHosts(env), ...parsed]);
  const added = hosts.filter((h) => !before.has(keyOf(h)));
  writeSandboxHosts(hosts, env);
  return { hosts, added };
}

/** Removes host specs; returns the new list and what was removed, or an error. */
export function removeSandboxHosts(specs: string[], env: NodeJS.ProcessEnv = process.env): { hosts: SandboxHost[]; removed: SandboxHost[] } | { error: string } {
  const drop = new Set<string>();
  for (const spec of specs) {
    const one = parseHostSpec(spec);
    if ("error" in one) return { error: one.error };
    drop.add(keyOf(one));
  }
  const current = readSandboxHosts(env);
  const removed = current.filter((h) => drop.has(keyOf(h)));
  const hosts = current.filter((h) => !drop.has(keyOf(h)));
  writeSandboxHosts(hosts, env);
  return { hosts, removed };
}
