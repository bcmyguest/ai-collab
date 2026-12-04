/**
 * The operator token: a second bus credential that only the UI server (the phone's backend) holds. Agents keep the
 * shared bus token. The bus stamps an event `verified` only when it was posted with this token, so an operator message
 * or answer that reaches an agent as [operator-verified] came through the UI, not from another agent claiming
 * from=operator (docs/security.md#operator-verified-messages).
 *
 * The token lives only in a 0600 file next to bus-token; it is never put in an environment variable, a spawn env, a
 * sandbox upload or an OpenShell policy. isOperatorCredential is the one place that decides "this request is the
 * operator": a GitHub login checked against a trust file can replace its body later.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configDir } from "./config.ts";

/** The operator token's file: operator-token beside bus-token in the config dir. */
export function operatorTokenFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(configDir(env), "operator-token");
}

/** The operator token, or "" when the file is missing or empty. */
export function readOperatorToken(env: NodeJS.ProcessEnv = process.env): string {
  try { return readFileSync(operatorTokenFile(env), "utf8").trim(); } catch { return ""; }
}

/** Reads the operator token, creating it (mode 0600, exclusive create) on first use; the bus, the UI and setup all call this. */
export function ensureOperatorToken(env: NodeJS.ProcessEnv = process.env): string {
  const existing = readOperatorToken(env);
  if (existing) return existing;
  const file = operatorTokenFile(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, `op_${randomBytes(24).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    // Another process created it first: read theirs.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const token = readOperatorToken(env);
  if (!token) throw new Error(`operator token: ${file} is empty`);
  return token;
}

/** The seam that decides "this request is the operator": today, a Bearer header carrying the operator token. */
export function isOperatorCredential(authorization: string | undefined, operatorToken: string): boolean {
  if (!operatorToken || typeof authorization !== "string") return false;
  const got = Buffer.from(authorization);
  const want = Buffer.from(`Bearer ${operatorToken}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * The UI server's project configs: a project on the local bus (its token is the shared bus-token from defaults.json)
 * gets operatorToken, which lib/messaging.ts sends in place of token. token stays, so the UI's history and hub keys
 * do not change. Without the operator-token file the configs pass through unchanged and operator posts stay
 * unverified. Hosted projects carry their own tokens and are never passed here.
 */
export function withOperatorToken<T extends object>(projects: T[], env: NodeJS.ProcessEnv = process.env): Array<T & { operatorToken?: string }> {
  const operatorToken = readOperatorToken(env);
  const shared = sharedBusToken(env);
  if (!operatorToken || !shared) return projects;
  return projects.map((cfg) => ((cfg as { token?: unknown }).token === shared ? { ...cfg, operatorToken } : cfg));
}

// The shared bus token every agent holds: the tokenFile named in defaults.json.
function sharedBusToken(env: NodeJS.ProcessEnv): string {
  try {
    const defaults = JSON.parse(readFileSync(path.join(configDir(env), "defaults.json"), "utf8"));
    return typeof defaults?.tokenFile === "string" && path.isAbsolute(defaults.tokenFile) ? readFileSync(defaults.tokenFile, "utf8").trim() : "";
  } catch {
    return "";
  }
}
