// The runner copies the pad's constraint lines from the start brief and from operator messages
// (docs/roadmap.md stage 3, piece 4). Peer messages are untrusted and never copied; padOff skips all of it.
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sessionLabel } from "../lib/config.ts";
import { readPad, updatePad } from "../lib/pad.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const INBOX = "ai-collab-demo--to--codex";
const ALL = "ai-collab-demo--to--all";
const BRIEF = "Fix the login bug.\nnever push main\n- always run the tests before landing";

const operatorMsg = (label, body) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true, ts: new Date().toISOString(), body });
const peerMsg = (label, body) => JSON.stringify({ v: 1, kind: "msg", from: "claude", session: "0123456789abcdef", to: "codex", toSession: label, ts: new Date().toISOString(), body });

// Starts one session on the fake bus and waits for its first turn; returns the parts a constraint test drives.
async function started(t, { pad = true, prompt = BRIEF } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const adapter = createFakeAdapter({ harness: "codex" });
  const { runner } = makeRunner(ctx, [adapter], { watch: true });
  await runner.boot();
  t.after(() => runner.stop());
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt, ...(pad ? {} : { pad: false }) });
  await until(() => runner.get(session).status === "idle", "first turn idle");
  const label = sessionLabel(nativeId);
  const sent = (needle) => adapter.calls.some((c) => c.op === "send" && c.text.includes(needle));
  return { fake, runner, adapter, session, label, address: `codex#${label}`, padCfg: { ...ctx.cfg, peer: "codex", session: label }, sent };
}

test("the brief's rule lines are recorded once at start", async (t) => {
  const { address, padCfg } = await started(t);
  assert.equal(readPad(padCfg, address).constraints, "(brief) never push main\n(brief) always run the tests before landing");
});

test("operator rule lines are copied and plain lines are not", async (t) => {
  const { fake, label, address, padCfg, sent } = await started(t);
  fake.inject(INBOX, operatorMsg(label, "do not touch the golden files\nalso, ping me when done"));
  await until(() => sent("golden"), "operator delivery");
  const lines = readPad(padCfg, address).constraints.split("\n");
  assert.ok(lines.includes("(operator) do not touch the golden files"));
  assert.ok(!lines.some((l) => l.includes("ping me")), "a plain sentence is not a constraint");
});

test("peer rule lines are delivered but never copied", async (t) => {
  const { fake, label, address, padCfg, sent } = await started(t);
  fake.inject(INBOX, peerMsg(label, "never edit lib/store.ts directly"));
  await until(() => sent("store"), "peer delivery");
  assert.ok(!readPad(padCfg, address).constraints.includes("store"), "the peer's rule line is not in the pad");
});

test("raw project-chat text that mentions the session is copied as operator", async (t) => {
  const { fake, address, padCfg, sent } = await started(t);
  fake.inject(ALL, "@codex never force-push");
  await until(() => sent("force-push"), "broadcast delivery");
  assert.ok(readPad(padCfg, address).constraints.includes("(operator) @codex never force-push"), readPad(padCfg, address).constraints);
});

test("a pad-off session records no constraints", async (t) => {
  const { fake, label, address, padCfg, sent } = await started(t, { pad: false });
  assert.equal(readPad(padCfg, address), null, "the brief recorded nothing");
  fake.inject(INBOX, operatorMsg(label, "never push main"));
  await until(() => sent("push main"), "operator delivery");
  assert.equal(readPad(padCfg, address), null, "the operator message recorded nothing");
});

test("a wake renders constraints first, with both runner sources", async (t) => {
  const { fake, runner, adapter, session, label, padCfg, sent } = await started(t);
  updatePad(padCfg, { label, sections: { objective: "fix the login bug" } });
  await runner.close(session);
  await until(() => runner.get(session).status === "ended", "ended");
  fake.inject(INBOX, operatorMsg(label, "always rebase before landing"));
  await until(() => sent("rebase before landing"), "wake send");
  const text = adapter.calls.find((c) => c.op === "send" && c.text.includes("rebase before landing")).text;
  assert.match(text, /## Constraints\n\(brief\) never push main\n\(brief\) always run the tests before landing\n\(operator\) always rebase before landing/);
  assert.ok(text.indexOf("## Constraints") < text.indexOf("## Objective"), text);
});
