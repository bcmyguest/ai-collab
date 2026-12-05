// Confirms on the host that a project's OpenCode sandbox loads the temmo MCP server and can call one of its tools.
// Run by scripts/check-opencode-sandbox-mcp.mjs; `opencode mcp list` is no proof, it reports none for a flat mcp config.
import { HOME_IN, execArgv, opencodeSandboxName, runTool, SANDBOX, WORK } from "../lib/sandbox.ts";
import { NODE_IN } from "../lib/sandbox-app.ts";
import { TOOL_ENV } from "../lib/sandbox-tools.ts";
import { SERVE_PORT } from "./adapters/opencode-sandbox.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- the probe's report is JSON from inside the sandbox
type Json = any;
export type Check = { name: string; ok: boolean; detail: string };

export const CONFIG_IN = `${HOME_IN}/.config/opencode/opencode.json`;
const PASSWORD_IN = `${HOME_IN}/.opencode-serve/password`;
const PROBE_TIMEOUT_MS = 30_000;

// Runs inside the sandbox under the staged node: reads the staged config, speaks MCP to its temmo entry, asks the server.
export const PROBE = String.raw`
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
const env = process.env;
const out = { config: null, mcp: null, api: null };
const clip = (s) => String(s).slice(-1500);
let entry = null;
try {
  const mcp = JSON.parse(readFileSync(env.CHECK_CONFIG, "utf8")).mcp ?? {};
  entry = mcp.temmo && typeof mcp.temmo === "object" ? mcp.temmo : null;
  out.config = { flat: Object.keys(mcp).filter((k) => k !== "servers"), servers: mcp.servers ? Object.keys(mcp.servers) : null, entry };
} catch (error) { out.config = { error: error.message }; }
if (entry && Array.isArray(entry.command)) {
  out.mcp = await new Promise((resolve) => {
    const cwd = existsSync(env.CHECK_WORK) ? env.CHECK_WORK : env.CHECK_ROOT;
    const child = spawn(entry.command[0], entry.command.slice(1), { cwd, env: { ...env, ...(entry.environment ?? {}) }, stdio: ["pipe", "pipe", "pipe"] });
    const result = { tools: null, call: null, stderr: "" };
    let buf = "";
    const done = (extra) => { clearTimeout(timer); child.kill("SIGTERM"); resolve({ ...result, ...extra, stderr: clip(result.stderr) }); };
    const timer = setTimeout(() => done({ error: "no answer within 20 s" }), 20000);
    const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
    child.on("error", (error) => done({ error: error.message }));
    child.on("exit", (code) => done({ error: "the server exited (code " + code + ")" }));
    child.stderr.on("data", (d) => { result.stderr += d; });
    child.stdout.on("data", (d) => {
      buf += d;
      for (let at = buf.indexOf("\n"); at >= 0; at = buf.indexOf("\n")) {
        const line = buf.slice(0, at).trim();
        buf = buf.slice(at + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) { send({ method: "notifications/initialized" }); send({ id: 2, method: "tools/list", params: {} }); }
        else if (msg.id === 2) {
          result.tools = (msg.result?.tools ?? []).map((t) => t.name);
          send({ id: 3, method: "tools/call", params: { name: "list_agents", arguments: {} } });
        } else if (msg.id === 3) { result.call = msg.error ? { error: msg.error.message } : { isError: msg.result?.isError === true, text: clip(msg.result?.content?.[0]?.text ?? "") }; done({}); }
      }
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "temmo-opencode-check", version: "1" } } });
  });
}
try {
  const password = readFileSync(env.CHECK_PASSWORD, "utf8").trim();
  const res = await fetch("http://127.0.0.1:" + env.CHECK_PORT + "/api/mcp", { headers: { authorization: "Basic " + Buffer.from("opencode:" + password).toString("base64") }, signal: AbortSignal.timeout(5000) });
  out.api = { status: res.status, body: clip(await res.text()) };
} catch (error) { out.api = { error: error.message }; }
process.stdout.write(JSON.stringify(out) + "\n");
process.exit(0);
`;

// The status OpenCode reports for one MCP server in an /api/mcp body: {data: {name: {status}}}, a bare map, or a list.
export function mcpStatus(body: Json, name: string): string {
  const data = body && typeof body === "object" && "data" in body ? body.data : body;
  if (Array.isArray(data)) {
    const row = data.find((r) => r?.name === name);
    return row ? String(row.status ?? "listed") : "";
  }
  const row = data && typeof data === "object" ? data[name] : undefined;
  if (row === undefined) return "";
  return typeof row === "string" ? row : String(row?.status ?? "listed");
}

/** Reads the probe's report into one pass/fail line per claim. */
export function judge(report: Json): Check[] {
  const checks: Check[] = [];
  const config = report?.config ?? {};
  const flat = Array.isArray(config.flat) && config.flat.includes("temmo");
  checks.push({
    name: "config", ok: flat && !config.servers?.includes("temmo"),
    detail: config.error ? `cannot read ${CONFIG_IN}: ${config.error}`
      : flat ? `${CONFIG_IN} declares mcp.temmo`
      : config.servers?.includes("temmo") ? "temmo sits under mcp.servers, which opencode 2.2.6 ignores"
      : `${CONFIG_IN} has no mcp.temmo entry`,
  });
  const mcp = report?.mcp;
  const tools: string[] = Array.isArray(mcp?.tools) ? mcp.tools : [];
  checks.push({
    name: "tools", ok: tools.includes("reply_to_operator"),
    detail: !mcp ? "the server was not started (no entry)" : tools.length ? `${tools.length} tools, reply_to_operator ${tools.includes("reply_to_operator") ? "among them" : "missing"}` : `no tool list: ${mcp.error ?? "empty"} ${mcp.stderr ?? ""}`.trim(),
  });
  const call = mcp?.call;
  checks.push({
    name: "call", ok: !!call && !call.error && !call.isError,
    detail: call ? (call.error ?? (call.isError ? `list_agents failed: ${call.text}` : "list_agents answered")) : "list_agents was not called",
  });
  const api = report?.api ?? {};
  let status = "";
  if (api.status === 200) {
    try { status = mcpStatus(JSON.parse(api.body), "temmo"); } catch { status = ""; }
  }
  checks.push({
    name: "server", ok: status === "connected",
    detail: api.error ? `no opencode server answered on port ${SERVE_PORT} (${api.error}); open an OpenCode session in OpenShell first`
      : api.status !== 200 ? `/api/mcp answered ${api.status}: ${api.body}`
      : status ? `/api/mcp reports temmo ${status}` : `/api/mcp does not list temmo: ${api.body}`,
  });
  return checks;
}

/** Runs the probe in the project's OpenCode sandbox and judges it. */
export async function checkOpencodeSandboxMcp({ project, env = process.env, port = SERVE_PORT }: { project: string; env?: NodeJS.ProcessEnv; port?: number }) {
  const openshell = env.TEMMO_OPENSHELL_BIN || "openshell";
  const sandbox = opencodeSandboxName(project);
  const vars = {
    ...TOOL_ENV, HOME: HOME_IN, XDG_CONFIG_HOME: `${HOME_IN}/.config`, XDG_DATA_HOME: `${HOME_IN}/.local/share`,
    CHECK_CONFIG: CONFIG_IN, CHECK_PASSWORD: PASSWORD_IN, CHECK_PORT: String(port), CHECK_WORK: WORK, CHECK_ROOT: SANDBOX,
  };
  const argv = execArgv({ openshell, sandbox, env: vars, command: [NODE_IN, "--input-type=module", "-e", PROBE] });
  const run = await runTool(openshell, argv.slice(1), { env, timeoutMs: PROBE_TIMEOUT_MS });
  const line = run.stdout.trim().split("\n").pop() ?? "";
  let report: Json = null;
  try { report = JSON.parse(line); } catch { /* reported below */ }
  if (!report) {
    return { sandbox, ok: false, checks: [{ name: "probe", ok: false, detail: `the probe did not run in ${sandbox} (exit ${run.code}): ${(run.stderr || run.stdout).trim().slice(-500)}` }] };
  }
  const checks = judge(report);
  return { sandbox, ok: checks.every((c) => c.ok), checks };
}
