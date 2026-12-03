// The common tools every OpenShell agent sandbox gets: the image has no git or node, so the host's are uploaded to TOOLS.
// Extra tools the operator approved sit beside the file's own list in ~/.config/ai-collab/sandbox-tools.json (docs/sandbox-proposals.md).
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { sharedLibs, toolSources } from "./builder/stage.ts";
import { configDir } from "./config.ts";
import { readJson, writeFileAtomic } from "./store.ts";
import { findExecutable } from "./sessions/scope.ts";
import { execArgv, runTool, TOOLS, uploadFile, uploadTree } from "./sandbox.ts";

/** What every agent sandbox has under TOOLS/bin, builders included (test/sandbox-contract.test.mjs). */
export const COMMON_TOOLS = ["git", "npm", "npx", "oncebitten"] as const;

export const SANDBOX_TOOLS_FILE = "sandbox-tools.json";
// One safe PATH binary name: no slash, no leading dot or dash, so a config entry cannot name a path or a flag.
export const TOOL_NAME = /^[a-z0-9][a-z0-9._+-]{0,63}$/;
/** The env a process in the sandbox needs to find the uploaded tools. */
export const TOOL_ENV = {
  PATH: `${TOOLS}/bin:${TOOLS}/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, GIT_EXEC_PATH: `${TOOLS}/git-core`, LD_LIBRARY_PATH: `${TOOLS}/lib`,
};
const TOOLCHAIN_MARK = `${TOOLS}/.toolchain`;

/** Path of the approved extra-tools file under the config directory. */
export function sandboxToolsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configDir(env), SANDBOX_TOOLS_FILE);
}

/** Tool names from sandbox-tools.json; missing or invalid file → []. Never creates the file. */
export function readSandboxTools(env: NodeJS.ProcessEnv = process.env): string[] {
  const value = readJson(sandboxToolsPath(env));
  const list = Array.isArray(value) ? value
    : value && typeof value === "object" && Array.isArray((value as { tools?: unknown }).tools)
      ? (value as { tools: unknown[] }).tools
      : [];
  const seen = new Set<string>();
  for (const entry of list) if (typeof entry === "string" && TOOL_NAME.test(entry)) seen.add(entry);
  return [...seen].sort();
}

/** Writes `{ "tools": [...] }` atomically; creates the config directory when needed. */
export function writeSandboxTools(names: string[], env: NodeJS.ProcessEnv = process.env): void {
  const tools = [...new Set(names.filter((n) => TOOL_NAME.test(n)))].sort();
  writeFileAtomic(sandboxToolsPath(env), `${JSON.stringify({ tools }, null, 2)}\n`);
}

/** The host binary a tool name resolves to on PATH, or "" when nothing executable answers it. */
export function resolveToolOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return TOOL_NAME.test(name) ? findExecutable(name, env.PATH || "") : "";
}

/** Adds tool names; every name must resolve on the host PATH or nothing is written. */
export function addSandboxTools(names: string[], env: NodeJS.ProcessEnv = process.env): { tools: string[]; added: string[] } | { error: string } {
  const parsed: string[] = [];
  for (const name of names) {
    if (!TOOL_NAME.test(name)) return { error: `"${name}" is not a tool name (lowercase letters, digits, . _ + -)` };
    if ((COMMON_TOOLS as readonly string[]).includes(name)) return { error: `${name} is in every sandbox already; it does not belong in ${SANDBOX_TOOLS_FILE}` };
    if (!resolveToolOnPath(name, env)) return { error: `${name} is not an executable on the host PATH` };
    parsed.push(name);
  }
  const before = new Set(readSandboxTools(env));
  const tools = [...new Set([...before, ...parsed])].sort();
  writeSandboxTools(tools, env);
  return { tools, added: tools.filter((n) => !before.has(n)) };
}

/** Removes tool names; unknown names are simply not removed. */
export function removeSandboxTools(names: string[], env: NodeJS.ProcessEnv = process.env): { tools: string[]; removed: string[] } | { error: string } {
  for (const name of names) if (!TOOL_NAME.test(name)) return { error: `"${name}" is not a tool name (lowercase letters, digits, . _ + -)` };
  const drop = new Set(names);
  const current = readSandboxTools(env);
  const tools = current.filter((n) => !drop.has(n));
  writeSandboxTools(tools, env);
  return { tools, removed: current.filter((n) => drop.has(n)) };
}

/** The approved extra tools with their host binaries; a name that no longer resolves maps to "". */
export function extraToolSources(env: NodeJS.ProcessEnv = process.env): Array<[string, string]> {
  return readSandboxTools(env).map((name): [string, string] => [name, resolveToolOnPath(name, env)]);
}

/** Stages the host's git, git-core, oncebitten, node and npm, plus the approved extras, under dir with their non-glibc libraries; `key` changes when any of them does. */
export async function stageToolchain(dir: string, env: NodeJS.ProcessEnv, log?: (line: string) => void) {
  const src = toolSources({ root: "", harness: "" }, env);
  const extras = extraToolSources(env);
  const tools = join(dir, "tools");
  mkdirSync(join(tools, "bin"), { recursive: true });
  const copies: Array<[string, string]> = [["git", src.git], ["oncebitten", src.oncebitten], ...extras];
  for (const [bin, from] of copies) {
    if (from) { copyFileSync(from, join(tools, "bin", bin)); chmodSync(join(tools, "bin", bin), 0o755); }
    else if (log) log(`no ${bin} found on the host; the sandbox has none`);
  }
  const binaries = [src.git, src.node, ...extras.map(([, from]) => from)].filter(Boolean);
  const libs = [...new Set((await Promise.all(binaries.map((bin) => sharedLibs(bin, env)))).flat())];
  // The image lacks some of their libraries (libatomic.so.1, measured 2026-11-22); glibc itself stays the image's.
  if (libs.length) mkdirSync(join(tools, "lib"), { recursive: true });
  // Named by the soname ldd printed, not the real file's name, or the loader misses it.
  for (const lib of libs) copyFileSync(realpathSync(lib), join(tools, "lib", basename(lib)));
  if (src.npm) {
    symlinkSync(`${TOOLS}/node/lib/node_modules/npm/bin/npm-cli.js`, join(tools, "bin", "npm"));
    symlinkSync(`${TOOLS}/node/lib/node_modules/npm/bin/npx-cli.js`, join(tools, "bin", "npx"));
  }
  const extrasKey = extras.map(([name, from]) => `${name}=${from}`).sort().join("\n");
  const key = createHash("sha256").update([src.git, src.gitCore, src.oncebitten, src.node, src.npm, extrasKey].join("\n")).digest("hex").slice(0, 16);
  writeFileSync(join(tools, basename(TOOLCHAIN_MARK)), `${key}\n`);
  return { tools, gitCore: src.gitCore, node: src.node, npm: src.npm, libs, key };
}

/** Uploads the common tools to TOOLS unless the sandbox already has this host's set (TOOLCHAIN_MARK holds its key). */
export async function uploadToolchain({ openshell, env, sandbox, label, log }: { openshell: string; env: NodeJS.ProcessEnv; sandbox: string; label: string; log: (line: string) => void }) {
  const exec = (command: string[]) => runTool(openshell, execArgv({ openshell, sandbox, command }).slice(1), { env });
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-tools-"));
  try {
    // Held back until the mark check: a sandbox that already has this host's set logs nothing.
    const missing: string[] = [];
    const staged = await stageToolchain(dir, env, (line) => missing.push(`${label}: ${line}`));
    if ((await exec(["cat", TOOLCHAIN_MARK])).stdout.trim() === staged.key) return;
    if (!staged.node) log(`${label}: no node found on the host; the sandbox has none`);
    for (const line of missing) log(line);
    const mark = join(staged.tools, basename(TOOLCHAIN_MARK));
    const key = readFileSync(mark, "utf8");
    rmSync(mark);
    await uploadTree({ openshell, env, sandbox, local: staged.tools, remote: dirname(TOOLS), gitIgnore: false });
    if (staged.gitCore) await uploadTree({ openshell, env, sandbox, local: staged.gitCore, remote: TOOLS, gitIgnore: false });
    if (staged.node) await uploadFile({ openshell, env, sandbox, local: staged.node, remoteDir: `${TOOLS}/node/bin` });
    if (staged.npm) await uploadTree({ openshell, env, sandbox, local: staged.npm, remote: `${TOOLS}/node/lib/node_modules`, gitIgnore: false });
    // The mark goes last, so an upload cut short is redone on the next start.
    writeFileSync(mark, key);
    await uploadFile({ openshell, env, sandbox, local: mark, remoteDir: TOOLS });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
