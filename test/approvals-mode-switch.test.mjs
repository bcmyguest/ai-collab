// A terminal Claude session's saved /permission mode rides on the next phone Allow as a setMode update; auto mode keeps its own prompts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { approvalOutput, decideApproval, switchTarget } from "../lib/approvals.ts";
import { allowLabel } from "../web/lib/a2ui.js";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const ALL = "ai-collab-demo--to--all";
const SESSION = "aabbccddeeff0011";
const BASH = { tool_name: "Bash", tool_input: { command: "make" } };
const AFK_ON = () => ({ mode: "on", ts: 0 });

const envelopes = (fake, kind) => fake.state.publishes.map((p) => { try { return parseWireEnvelope(p.message); } catch { return null; } }).filter((m) => m?.kind === kind);

async function published(fake) {
  for (let i = 0; i < 200; i++) {
    const found = envelopes(fake, "approval")[0];
    if (found) return found;
    await delay(10);
  }
  throw new Error("no approval published");
}

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "claude", AI_COLLAB_PEERS: "claude,codex" });
  return { fake, cfg: { ...loadConfig(env), session: SESSION } };
}

test("switchTarget names a saved Claude mode that differs from the live one, else nothing", () => {
  assert.equal(switchTarget("default", "auto"), "auto");
  assert.equal(switchTarget("auto", "auto"), "");
  assert.equal(switchTarget("default", undefined), "");
  assert.equal(switchTarget("default", "auto-afk"), "");
  assert.equal(switchTarget(undefined, "bypassPermissions"), "bypassPermissions");
});

test("an allow with switchTo carries a session setMode update; a deny never does", () => {
  assert.deepEqual(approvalOutput("claude", { behavior: "allow", switchTo: "auto" }).hookSpecificOutput.decision,
    { behavior: "allow", updatedPermissions: [{ type: "setMode", mode: "auto", destination: "session" }] });
  assert.equal(approvalOutput("claude", { behavior: "deny", switchTo: "auto" }).hookSpecificOutput.decision.updatedPermissions, undefined);
});

test("the card names the mode its Allow switches to", () => {
  assert.equal(allowLabel({}), "Allow");
  assert.equal(allowLabel({ switchTo: "auto" }), "Allow · switch to auto");
});

test("a saved mode goes on the card, and the phone's allow switches the session to it", async (t) => {
  const { fake, cfg } = await setup(t);
  const pending = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: { ...BASH, permission_mode: "default" }, mode: AFK_ON, saved: () => "auto" });
  const asked = await published(fake);
  assert.equal(asked.switchTo, "auto");
  fake.injectVerified(ALL, `reply ${asked.id} allow`);
  assert.deepEqual((await pending).hookSpecificOutput.decision.updatedPermissions, [{ type: "setMode", mode: "auto", destination: "session" }]);
});

test("a session already in auto mode keeps its prompt and posts no card", async (t) => {
  const { fake, cfg } = await setup(t);
  const out = await decideApproval(cfg, { host: "claude", key: "permissionrequest", input: { ...BASH, permission_mode: "auto" }, mode: AFK_ON, saved: () => "auto" });
  assert.deepEqual(out, {});
  assert.equal(envelopes(fake, "approval").length, 0);
});

test("a prompt with no saved mode posts a plain card", async (t) => {
  const { fake, cfg } = await setup(t);
  const pending = decideApproval(cfg, { host: "claude", key: "permissionrequest", input: { ...BASH, permission_mode: "default" }, mode: AFK_ON, saved: () => undefined });
  const asked = await published(fake);
  assert.equal(asked.switchTo, undefined);
  fake.injectVerified(ALL, `reply ${asked.id} allow`);
  assert.deepEqual((await pending).hookSpecificOutput.decision, { behavior: "allow" });
});
