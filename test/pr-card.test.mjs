// request_pr: the agent's create-PR request rides the channel as an approval-shaped card the hook never sees.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { requestPr } from "../lib/pr-card.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const ALL = "ai-collab-demo--to--all";
const SESSION = "aabbccddeeff0011";

const cards = fake => fake.state.publishes
  .map(p => { try { return { ...parseWireEnvelope(p.message), topic: p.topic, title: p.title }; } catch { return null; } })
  .filter(m => m?.kind === "approval" && m.tool === "create_pr");

test("requestPr publishes a create_pr card to the channel and returns its id", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "codex" })), session: SESSION };
  const id = await requestPr(cfg, "npm test: 42 passing\nrebase onto main: clean", "codex");
  const [card] = cards(fake);
  assert.equal(card.id, id);
  assert.match(id, /^[a-f0-9]{12}$/);
  assert.equal(card.topic, ALL);
  assert.equal(card.tool, "create_pr");
  assert.equal(card.from, "codex");
  assert.equal(card.session, SESSION);
  assert.equal(card.harness, "codex");
  assert.equal(card.summary, "npm test: 42 passing\nrebase onto main: clean");
  // expiresAt 0: the card waits for the operator; no hook is waiting on this one.
  assert.equal(card.expiresAt, 0);
  assert.equal(card.title, "PR request from codex");
});

test("requestPr keeps an empty note and trims one past 500 chars", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "claude" })), session: SESSION };
  await requestPr(cfg, "", "claude");
  await requestPr(cfg, "x".repeat(600), "claude");
  const [bare, long] = cards(fake);
  assert.equal(bare.summary, "");
  assert.equal(long.summary.length, 500);
});
