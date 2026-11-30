// pi facts the adapter, setup, the extension and the OpenShell staging share: the package, the version floor, the MCP entry.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";

export const PI_PACKAGE = "@earendil-works/pi-coding-agent";
export const PI_MIN_VERSION = [1, 7, 0];
export const PI_INSTALL = `npm i -g ${PI_PACKAGE}@^1.7`;
// The MCP server name; pi names its tools mcp__ai_collab__<tool> (hyphen to underscore).
export const PI_MCP_SERVER = "ai-collab";
const VERSION_MS = 15000;
const VERSION = /(\d+)\.(\d+)\.(\d+)/;

// Version checks by binary path and mtime: an upgrade in place changes the mtime.
const checked = new Map<string, Promise<string>>();

/** "" when `pi --version` output names 1.7 or later, else the refusal with the install command. */
export function piVersionProblem(output: string | null | undefined): string {
  const match = VERSION.exec(String(output ?? ""));
  if (!match) return `pi did not report a version; install pi 1.7 or later: ${PI_INSTALL}`;
  const version = match.slice(1, 4).map(Number);
  const older = PI_MIN_VERSION.findIndex((n, i) => version[i] !== n);
  if (older >= 0 && version[older] < PI_MIN_VERSION[older]) return `pi ${match[0]} is older than 1.7; install pi 1.7 or later: ${PI_INSTALL}`;
  return "";
}

/** The refusal for a missing pi binary. */
export const piMissing = () => `pi is not installed (no pi on PATH); install pi 1.7 or later: ${PI_INSTALL}`;

/** "" when the pi at file is 1.7 or later, else the refusal; cached per binary path and mtime. */
export function checkPi(file: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (!file) return Promise.resolve(piMissing());
  let key = file;
  try { key = `${file}:${statSync(file).mtimeMs}`; } catch { return Promise.resolve(piMissing()); }
  let result = checked.get(key);
  if (!result) {
    result = new Promise((resolve) => {
      execFile(file, ["--version"], { env: { ...env, PI_OFFLINE: "1" }, timeout: VERSION_MS, encoding: "utf8" }, (error, stdout, stderr) => {
        if (error && !stdout) return resolve(`pi --version failed (${error.message.split("\n")[0]}); install pi 1.7 or later: ${PI_INSTALL}`);
        resolve(piVersionProblem(`${stdout}\n${stderr}`));
      });
    });
    checked.set(key, result);
  }
  return result;
}

/** The ai-collab stdio MCP server entry for pi: declared to the model directly, with no tool_search or codemode step. */
export function piMcpServer({ command, script, env }: { command: string; script: string; env?: Record<string, string> }) {
  return { command, args: [script, "pi"], ...(env ? { env } : {}), exposure: "direct" as const };
}

/** An mcp.json body holding the ai-collab server. */
export function piMcpJson(server: ReturnType<typeof piMcpServer>): string {
  return `${JSON.stringify({ mcpServers: { [PI_MCP_SERVER]: server } }, null, 2)}\n`;
}
