// The ai-collab app inside an OpenShell sandbox: its scripts, the host bus config and the MCP server entry, shared by every staging path.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { APP_IN, CODE_MCP, sandboxBus, sandboxDefaults } from "./builder/policy.ts";
import { APP_ROOT } from "./builder/state.ts";
import { HOME_IN, hostTokenFile, NTFY_TOKEN_IN, TOOLS, uploadFile, uploadSecret, uploadTree, WORK } from "./sandbox.ts";

/** The app parts a sandbox needs to run the ai-collab CLI and MCP servers under TOOLS/ai-collab. */
export const APP_PARTS = ["package.json", "scripts", "lib", "web/lib"];
/** The node every sandbox gets from the common toolchain (lib/sandbox-tools.ts). */
export const NODE_IN = `${TOOLS}/node/bin/node`;
/** The bus MCP server script inside a sandbox. */
export const MCP_IN = `${APP_IN}/scripts/ai-collab-mcp.mjs`;

/** Copies the app parts under tools/ai-collab of a staging tools tree. */
export function stageApp(tools: string, root = APP_ROOT) {
  for (const part of APP_PARTS) if (existsSync(join(root, part))) cpSync(join(root, part), join(tools, "ai-collab", part), { recursive: true });
}

/**
 * Writes the sandbox home's ai-collab config: defaults.json with the host bus, and projects.json mapping `root` to the
 * project when one is named. tokenFile is the uploaded in-sandbox path, never the host's.
 */
export function stageBusConfig(home: string, { project, root, token }: { project?: string; root: string; token: boolean }) {
  const config = join(home, ".config", "ai-collab");
  mkdirSync(config, { recursive: true });
  const tokenFile = token ? NTFY_TOKEN_IN : undefined;
  writeFileSync(join(config, "defaults.json"), sandboxDefaults({ tokenFile }));
  if (project) writeFileSync(join(config, "projects.json"), `${JSON.stringify([{ root, project, ...sandboxBus(tokenFile) }], null, 2)}\n`);
  return config;
}

/** The stdio ai-collab MCP server a sandboxed harness runs: staged node and script, the project and peer in its env. */
export function busMcpServer({ project, peer, host }: { project?: string; peer: string; host?: string }) {
  return { command: NODE_IN, args: [MCP_IN, ...(host ? [host] : [])], env: { ...(project ? { AI_COLLAB_PROJECT: project } : {}), AI_COLLAB_PEER: peer } };
}

/** The code-mode MCP server beside it, run the same way; null when the app has no such script. */
export function codeMcpServer({ project, peer, host }: { project?: string; peer: string; host?: string }, root = APP_ROOT) {
  if (!existsSync(join(root, CODE_MCP))) return null;
  return { command: NODE_IN, args: [`${APP_IN}/${CODE_MCP}`, ...(host ? [host] : [])], env: { ...(project ? { AI_COLLAB_PROJECT: project } : {}), AI_COLLAB_PEER: peer } };
}

/** The Codex config.toml a sandbox home gets: the bus and code-mode MCP servers under the staged node. */
export function codexMcpToml(project: string) {
  const env = { XDG_CONFIG_HOME: `${HOME_IN}/.config`, LD_LIBRARY_PATH: `${TOOLS}/lib` };
  const servers = { "ai-collab": busMcpServer({ project, peer: "codex", host: "codex" }), "ai-collab-code": codeMcpServer({ project, peer: "codex", host: "codex" }) };
  return Object.entries(servers).filter(([, s]) => s).map(([name, s]) => {
    const server = s as ReturnType<typeof busMcpServer>;
    const vars = Object.entries({ ...env, ...server.env }).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join("\n");
    return `[mcp_servers.${JSON.stringify(name)}]\ncommand = ${JSON.stringify(server.command)}\nargs = ${JSON.stringify(server.args)}\n\n[mcp_servers.${JSON.stringify(name)}.env]\n${vars}\n`;
  }).join("\n");
}

/**
 * Uploads the app, the home's bus config and the host's bus token into a runner sandbox, so its MCP servers start and
 * reach the host bus. The token goes as an uploaded file, never through argv or env; Codex also gets its config.toml.
 */
export async function uploadApp({ openshell, env, sandbox, project, harness }: { openshell: string; env: NodeJS.ProcessEnv; sandbox: string; project: string; harness: string }) {
  const dir = mkdtempSync(join(tmpdir(), "ai-collab-sandbox-app-"));
  try {
    const tools = join(dir, "tools");
    mkdirSync(tools, { recursive: true });
    stageApp(tools);
    const home = join(dir, "home");
    const token = hostTokenFile(env);
    const config = stageBusConfig(home, { project, root: WORK, token: Boolean(token) });
    // An upload replaces its target, so only ai-collab's own dirs and files go: the home keeps its login and transcripts.
    await uploadTree({ openshell, env, sandbox, local: join(tools, "ai-collab"), remote: TOOLS, gitIgnore: false });
    await uploadTree({ openshell, env, sandbox, local: config, remote: `${HOME_IN}/.config`, gitIgnore: false });
    if (harness === "codex") {
      writeFileSync(join(dir, "config.toml"), codexMcpToml(project));
      await uploadFile({ openshell, env, sandbox, local: join(dir, "config.toml"), remoteDir: `${HOME_IN}/.codex` });
    }
    if (token) await uploadSecret({ openshell, env, sandbox, file: token, remoteDir: dirname(NTFY_TOKEN_IN), name: basename(NTFY_TOKEN_IN), tmpPrefix: "ai-collab-sandbox-token-" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
