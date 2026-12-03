// propose_sandbox_change: validation, the card envelope, and the outcome the proposing agent reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { approvalEnd } from "../lib/operator.ts";
import { publish } from "../lib/messaging.ts";
import { findProposal, listProposals, proposeSandboxChange, validateChange, waitForChangeResult } from "../lib/sandbox-proposal.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const ALL = "ai-collab-demo--to--all";
const SESSION = "aabbccddeeff0011";

const agent = fake => ({ ...loadConfig(peerEnv(fake, { peer: "codex" })), session: SESSION });
const envelopes = (fake, kind) => fake.state.publishes
  .map(p => { try { return { ...parseWireEnvelope(p.message), topic: p.topic }; } catch { return null; } })
  .filter(e => e?.kind === kind);

test("validateChange normalizes a good change and refuses junk", () => {
  assert.match(validateChange({ reason: "" }).error, /reason/);
  assert.match(validateChange({ reason: "x" }).error, /at least one/);
  assert.match(validateChange({ add_hosts: ["not a host!!"], reason: "x" }).error, /host/);
  assert.match(validateChange({ add_tools: ["git"], reason: "x" }).error, /every sandbox/);
  assert.match(validateChange({ add_tools: ["Bad Name"], reason: "x" }).error, /tool name/);
  assert.match(validateChange({ add_hosts: ["api.example.com:443"], remove_hosts: ["api.example.com:443"], reason: "x" }).error, /added and removed/);
  assert.match(validateChange({ add_tools: ["rg"], remove_tools: ["rg"], reason: "x" }).error, /added and removed/);
  const ok = validateChange({ add_hosts: ["api.example.com:443", "api.example.com:443"], add_tools: ["rg", "rg"], reason: "  need rg  " });
  assert.equal(ok.change.addHosts.length, 1);
  assert.deepEqual(ok.change.addTools, ["rg"]);
  assert.equal(ok.reason, "need rg");
});

test("proposeSandboxChange posts an approval card and returns the pending id", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const res = await proposeSandboxChange(agent(fake), { add_hosts: ["api.example.com:443"], add_tools: ["rg"], reason: "fetch from the api" }, { harness: "codex" });
  assert.match(res.id, /^[a-f0-9]{12}$/);
  assert.equal(res.status, "pending");
  assert.equal(res.reason, "fetch from the api");
  const [card] = envelopes(fake, "approval");
  assert.equal(card.tool, "sandbox_change");
  assert.equal(card.id, res.id);
  assert.equal(card.from, "codex");
  assert.equal(card.session, SESSION);
  assert.equal(card.harness, "codex");
  assert.ok(!card.expiresAt, "the proposal card never expires on its own");
  assert.deepEqual(card.change, { add_hosts: ["api.example.com"], remove_hosts: [], add_tools: ["rg"], remove_tools: [] });
  assert.match(card.diff, /\+ api\.example\.com/);
  assert.match(card.summary, /fetch from the api/);
  assert.equal(card.topic, ALL);
});

test("listProposals and findProposal track the card and its close", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = agent(fake);
  const operator = loadConfig(peerEnv(fake, { peer: "operator" }));
  const res = await proposeSandboxChange(cfg, { add_hosts: ["api.example.com:443"], reason: "api" });
  const open = await listProposals(cfg);
  assert.equal(open.length, 1);
  assert.equal(open[0].id, res.id);
  assert.equal(open[0].status, "pending");
  assert.equal(open[0].sender, `codex#${SESSION}`);
  assert.equal(open[0].reason, "api");
  await publish(operator, ALL, approvalEnd(operator, res.id, "allowed", { why: "hosts +api.example.com:443" }));
  const found = await findProposal(cfg, res.id);
  assert.equal(found.status, "applied");
  assert.equal(found.why, "hosts +api.example.com:443");
});

test("waitForChangeResult returns the decision, pending when nobody answers", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = agent(fake);
  const operator = loadConfig(peerEnv(fake, { peer: "operator" }));
  const res = await proposeSandboxChange(cfg, { add_tools: ["rg"], reason: "ripgrep" });
  setTimeout(() => publish(operator, ALL, approvalEnd(operator, res.id, "denied", { why: "no" })), 50);
  assert.deepEqual(await waitForChangeResult(cfg, res.id, { seconds: 5 }), { id: res.id, status: "denied", why: "no" });
  assert.deepEqual(await waitForChangeResult(cfg, "ffffffffffff", { seconds: 1 }), { id: "ffffffffffff", status: "pending" });
  await assert.rejects(() => waitForChangeResult(cfg, "nope", {}), /Invalid proposal ID/);
});
