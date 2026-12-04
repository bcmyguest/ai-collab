/**
 * The signing half of signed approvals (docs/security.md#signed-approvals): only the UI server imports this module.
 * The Ed25519 private key lives in a 0600 file beside operator-token in the config dir; no environment variable,
 * spawn env, sandbox upload or OpenShell policy carries it. Its public half sits beside it (0644) for verifiers.
 */
import { createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configDir } from "./config.ts";
import { APPROVAL_PUBLIC_KEY_FILE, APPROVAL_TTL_MS, SIGNED_PREFIX, validClaims, type ApprovalClaims } from "./signed-approval.ts";

const KEY_FILE = "approval-ed25519.key";

/** The private key's file in the config dir. */
export function approvalKeyFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(configDir(env), KEY_FILE);
}

/** Reads the signing key, creating the pair on first use (exclusive 0600 create; a concurrent creator's key wins). */
export function ensureApprovalKey(env: NodeJS.ProcessEnv = process.env): KeyObject {
  const file = approvalKeyFile(env);
  try { return createPrivateKey(readFileSync(file, "utf8")); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  try {
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
    writeFileSync(path.join(configDir(env), APPROVAL_PUBLIC_KEY_FILE), publicKey.export({ type: "spki", format: "pem" }), { mode: 0o644 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return createPrivateKey(readFileSync(file, "utf8"));
}

/** Signs one approval for one call; the nonce and expiry are set here, never by the caller. Returns "signed:<token>". */
export function signApproval(key: KeyObject, fields: { session: string; tool: string; inputHash: string; requestId: string; by?: string }, now = Date.now()): string {
  const claims: ApprovalClaims = {
    v: 1, session: fields.session, tool: fields.tool, inputHash: fields.inputHash, requestId: fields.requestId,
    iat: now, exp: now + APPROVAL_TTL_MS, nonce: randomBytes(16).toString("hex"), ...(fields.by ? { by: fields.by } : {}),
  };
  if (!validClaims(claims)) throw new Error("Invalid approval fields");
  const data = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${SIGNED_PREFIX}${data}.${sign(null, Buffer.from(data), key).toString("base64url")}`;
}
