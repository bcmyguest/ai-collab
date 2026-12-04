/**
 * Signed approvals: the operator allows one exact tool call from the phone, and code (not a model reading text) checks
 * it before the harness runs the call (docs/security.md#signed-approvals).
 *
 * The UI server signs an approval record with an Ed25519 private key only it holds (lib/approval-signer.ts). This
 * module holds no private key: it verifies a record against the trusted public keys and the pending call, and burns
 * its nonce so the record allows that call once. It is harness-agnostic; claudePreToolUse adapts a result to
 * Claude Code's PreToolUse output, and `ai-collab approval verify` runs the same check from a shell.
 *
 * Token: base64url(JSON claims) "." base64url(Ed25519 signature over the first part).
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configDir, stateDir } from "./config.ts";

export const APPROVAL_TTL_MS = 10 * 60 * 1000;
export const APPROVAL_PUBLIC_KEY_FILE = "approval-ed25519.pub";
// Prefix of the reply body that carries a token: "reply <id> allow signed:<token>".
export const SIGNED_PREFIX = "signed:";
const HEX64 = /^[a-f0-9]{64}$/;
const REQUEST_ID = /^[a-f0-9]{12}$/;
const SESSION = /^[a-f0-9]{16}$/;
const NONCE = /^[a-f0-9]{32}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const TOOL_MAX = 128;
const TOKEN_MAX = 4096;

export type ApprovalClaims = {
  v: 1; session: string; tool: string; inputHash: string; requestId: string; iat: number; exp: number; nonce: string; by?: string;
};
export type PendingCall = { session: string; tool: string; input: unknown; requestId?: string };
export type RefusalReason = "unsigned" | "malformed" | "bad-signature" | "expired" | "session" | "tool" | "input" | "request" | "replayed" | "no-trusted-key";
export type Verdict = { ok: true; claims: ApprovalClaims } | { ok: false; reason: RefusalReason };

/** JSON with object keys sorted at every depth, so equal inputs hash equally whatever their key order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** sha256 of the tool name and its exact input; any change to the input (command, patch, path) changes the hash. */
export function approvalInputHash(tool: string, input: unknown): string {
  return createHash("sha256").update(`${tool}\n${canonicalJson(input)}`).digest("hex");
}

/** Whether claims have the shape and field limits a signer may emit. */
export function validClaims(c: unknown): c is ApprovalClaims {
  const x = c as ApprovalClaims;
  return !!x && typeof x === "object" && x.v === 1 && SESSION.test(String(x.session)) && typeof x.tool === "string"
    && x.tool.length > 0 && x.tool.length <= TOOL_MAX && HEX64.test(String(x.inputHash)) && REQUEST_ID.test(String(x.requestId))
    && Number.isSafeInteger(x.iat) && Number.isSafeInteger(x.exp) && x.exp > x.iat && x.exp - x.iat <= APPROVAL_TTL_MS
    && NONCE.test(String(x.nonce)) && (x.by === undefined || LOGIN.test(String(x.by)));
}

/**
 * The seam that decides which public keys sign approvals: today, the UI server's key file in the config dir.
 * GitHub login or a well-known trust file replaces this body later; every verifier calls only this.
 */
export function trustedApprovalKeys(env: NodeJS.ProcessEnv = process.env): KeyObject[] {
  try {
    return [createPublicKey(readFileSync(path.join(configDir(env), APPROVAL_PUBLIC_KEY_FILE), "utf8"))];
  } catch {
    return [];
  }
}

/** Checks a token's signature, shape and expiry only, not what it is bound to. */
export function verifySignature(token: unknown, keys: KeyObject[], now = Date.now()): Verdict {
  if (typeof token !== "string" || !token) return { ok: false, reason: "unsigned" };
  if (!keys.length) return { ok: false, reason: "no-trusted-key" };
  const parts = token.startsWith(SIGNED_PREFIX) ? token.slice(SIGNED_PREFIX.length).split(".") : token.split(".");
  if (token.length > TOKEN_MAX || parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "malformed" };
  const [data, sig] = parts;
  const signed = keys.some((key) => {
    try { return verify(null, Buffer.from(data), key, Buffer.from(sig, "base64url")); } catch { return false; }
  });
  if (!signed) return { ok: false, reason: "bad-signature" };
  let claims: unknown;
  try { claims = JSON.parse(Buffer.from(data, "base64url").toString("utf8")); } catch { return { ok: false, reason: "malformed" }; }
  if (!validClaims(claims)) return { ok: false, reason: "malformed" };
  if (claims.exp <= now) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}

/** Verifies a token against one pending call: signature, expiry, session, tool, exact input and (when given) request id. */
export function verifyApproval(token: unknown, call: PendingCall, { keys, now = Date.now() }: { keys: KeyObject[]; now?: number }): Verdict {
  const v = verifySignature(token, keys, now);
  if (!v.ok) return v;
  const c = v.claims;
  if (c.session !== call.session) return { ok: false, reason: "session" };
  if (c.tool !== call.tool) return { ok: false, reason: "tool" };
  if (c.inputHash !== approvalInputHash(call.tool, call.input)) return { ok: false, reason: "input" };
  if (call.requestId !== undefined && c.requestId !== call.requestId) return { ok: false, reason: "request" };
  return v;
}

/** The approvals directory: pending tokens per session and burnt nonces. */
export function approvalsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(stateDir(env), "approvals");
}

const pendingDir = (dir: string, session: string) => path.join(dir, "pending", session);
const usedFile = (dir: string, nonce: string) => path.join(dir, "used", nonce);

/**
 * Burns a nonce: true for the first caller, false for every later one (an exclusive create, so of two racing hooks only
 * one wins). The marker holds the expiry; sweepUsed drops it once the record could no longer verify anyway.
 */
export function burnNonce(dir: string, claims: ApprovalClaims): boolean {
  mkdirSync(path.join(dir, "used"), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(usedFile(dir, claims.nonce), String(claims.exp), { flag: "wx", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function sweepUsed(dir: string, now: number): void {
  let names: string[] = [];
  try { names = readdirSync(path.join(dir, "used")); } catch { return; }
  for (const name of names) {
    const file = path.join(dir, "used", name);
    let exp = 0;
    try { exp = Number(readFileSync(file, "utf8")) || 0; } catch { continue; }
    if (exp <= now) rmSync(file, { force: true });
  }
}

/** Stores a signature-checked token for its session so the pre-call gate can find it; returns the claims or the refusal. */
export function savePendingApproval(dir: string, token: string, keys: KeyObject[], now = Date.now()): Verdict {
  const v = verifySignature(token, keys, now);
  if (!v.ok) return v;
  if (readUsed(dir, v.claims.nonce)) return { ok: false, reason: "replayed" };
  const target = pendingDir(dir, v.claims.session);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const tmp = path.join(target, `.${v.claims.nonce}.tmp`);
  writeFileSync(tmp, token, { mode: 0o600 });
  renameSync(tmp, path.join(target, `${v.claims.nonce}.tok`));
  return v;
}

function readUsed(dir: string, nonce: string): boolean {
  try { readFileSync(usedFile(dir, nonce)); return true; } catch { return false; }
}

/**
 * The pre-call gate: finds this session's stored approval that verifies for exactly this call, burns its nonce and
 * returns it. Tokens that no longer verify (expired, forged, burnt) are removed. A refusal names the closest reason.
 */
export function takeApproval(dir: string, call: PendingCall, { keys, now = Date.now() }: { keys: KeyObject[]; now?: number }): Verdict {
  if (!SESSION.test(call.session)) return { ok: false, reason: "session" };
  sweepUsed(dir, now);
  let names: string[] = [];
  try { names = readdirSync(pendingDir(dir, call.session)).filter((n) => n.endsWith(".tok")); } catch { /* none stored */ }
  if (!names.length) return { ok: false, reason: "unsigned" };
  let refusal: Verdict = { ok: false, reason: "unsigned" };
  for (const name of names.sort()) {
    const file = path.join(pendingDir(dir, call.session), name);
    let token = "";
    try { token = readFileSync(file, "utf8"); } catch { continue; }
    const v = verifyApproval(token, call, { keys, now });
    if (!v.ok) {
      if (["expired", "bad-signature", "malformed", "no-trusted-key"].includes(v.reason)) rmSync(file, { force: true });
      refusal = v;
      continue;
    }
    rmSync(file, { force: true });
    if (!burnNonce(dir, v.claims)) { refusal = { ok: false, reason: "replayed" }; continue; }
    return v;
  }
  return refusal;
}

export type ClaudePreToolUseOutput = { hookSpecificOutput?: { hookEventName: "PreToolUse"; permissionDecision: "allow"; permissionDecisionReason: string } };

/** Claude Code PreToolUse output: "allow" for a verified approval, {} (no decision, the normal permission flow) otherwise. */
export function claudePreToolUse(v: Verdict): ClaudePreToolUseOutput {
  if (!v.ok) return {};
  const by = v.claims.by ? ` by ${v.claims.by}` : "";
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse", permissionDecision: "allow",
      permissionDecisionReason: `ai-collab signed approval ${v.claims.requestId}${by}: allowed once for this exact input.`,
    },
  };
}
