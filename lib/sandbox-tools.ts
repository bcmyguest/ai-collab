// The common tools every OpenShell agent sandbox gets: the image has no git or node, so the host's are uploaded to TOOLS.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { NTFY_HOST, NTFY_PORT } from "./builder/policy.ts";
import { sharedLibs, toolSources } from "./builder/stage.ts";
import { execArgv, runTool, TOOLS, uploadFile, uploadTree } from "./sandbox.ts";

/** What every agent sandbox has under TOOLS/bin, builders included (test/sandbox-contract.test.mjs). */
export const COMMON_TOOLS = ["git", "npm", "npx", "oncebitten"] as const;
/** The env a process in the sandbox needs to find the uploaded tools. */
export const TOOL_ENV = {
  PATH: `${TOOLS}/bin:${TOOLS}/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, GIT_EXEC_PATH: `${TOOLS}/git-core`, LD_LIBRARY_PATH: `${TOOLS}/lib`,
};
const TOOLCHAIN_MARK = `${TOOLS}/.toolchain`;
/** The host bus as every sandbox reaches it; the one source is lib/builder/policy.ts. */
export const BUS_URL = `http://${NTFY_HOST}:${NTFY_PORT}`;
/** The peers every publishing sandbox lists: all four harnesses, whoever stages it. */
const SANDBOX_PEERS = "claude,codex,cursor,opencode";

/** The defaults.json a publishing sandbox gets: the host bus, its peers, and tokenFile (the in-sandbox path) when the host has a token. */
export function sandboxDefaults({ tokenFile }: { tokenFile?: string }) {
  return `${JSON.stringify({ url: BUS_URL, ...(tokenFile ? { tokenFile } : {}), peers: SANDBOX_PEERS }, null, 2)}\n`;
}

/** Stages the host's git, git-core, oncebitten, node and npm under dir, plus their non-glibc libraries; `key` changes when any of them does. */
export async function stageToolchain(dir: string, env: NodeJS.ProcessEnv) {
  const src = toolSources({ root: "", harness: "" }, env);
  const tools = join(dir, "tools");
  mkdirSync(join(tools, "bin"), { recursive: true });
  for (const [bin, from] of [["git", src.git], ["oncebitten", src.oncebitten]] as const) {
    if (from) { copyFileSync(from, join(tools, "bin", bin)); chmodSync(join(tools, "bin", bin), 0o755); }
  }
  const libs = [...new Set((await Promise.all([src.git, src.node].filter(Boolean).map((bin) => sharedLibs(bin, env)))).flat())];
  // The image lacks some of their libraries (libatomic.so.1, measured 2026-11-22); glibc itself stays the image's.
  if (libs.length) mkdirSync(join(tools, "lib"), { recursive: true });
  // Named by the soname ldd printed, not the real file's name, or the loader misses it.
  for (const lib of libs) copyFileSync(realpathSync(lib), join(tools, "lib", basename(lib)));
  if (src.npm) {
    symlinkSync(`${TOOLS}/node/lib/node_modules/npm/bin/npm-cli.js`, join(tools, "bin", "npm"));
    symlinkSync(`${TOOLS}/node/lib/node_modules/npm/bin/npx-cli.js`, join(tools, "bin", "npx"));
  }
  const key = createHash("sha256").update([src.git, src.gitCore, src.oncebitten, src.node, src.npm].join("\n")).digest("hex").slice(0, 16);
  writeFileSync(join(tools, basename(TOOLCHAIN_MARK)), `${key}\n`);
  return { tools, gitCore: src.gitCore, node: src.node, npm: src.npm, libs, key };
}

/** Uploads the common tools to TOOLS unless the sandbox already has this host's set (TOOLCHAIN_MARK holds its key). */
export async function uploadToolchain({ openshell, env, sandbox, label, log }: { openshell: string; env: NodeJS.ProcessEnv; sandbox: string; label: string; log: (line: string) => void }) {
  const exec = (command: string[]) => runTool(openshell, execArgv({ openshell, sandbox, command }).slice(1), { env });
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-tools-"));
  try {
    const staged = await stageToolchain(dir, env);
    if ((await exec(["cat", TOOLCHAIN_MARK])).stdout.trim() === staged.key) return;
    if (!staged.node) log(`${label}: no node found on the host; the sandbox has none`);
    for (const bin of ["git", "oncebitten"]) if (!existsSync(join(staged.tools, "bin", bin))) log(`${label}: no ${bin} found on the host; the sandbox has none`);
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
