// The phone card for a sandbox change: it shows the change the tap applies, and a reused id never applies.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { encodeEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { publish } from "../lib/messaging.ts";
import { readSandboxHosts } from "../lib/sandbox-hosts.ts";
import { findProposal, proposeSandboxChange, sandboxCardSummary, validateChange } from "../lib/sandbox-proposal.ts";
import { sandboxCli } from "../lib/sandbox-cli.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const ALL = "ai-collab-demo--to--all";
const SESSION = "0123456789abcdef";
const BASE = "http://127.0.0.1:8795";
const hostKeys = env => readSandboxHosts(env).map(h => `${h.host}:${h.port}`);

// An agent card with a forged summary: the text an attacker wants the operator to read, beside the change it wants applied.
function forgedCard(id, change, summary) {
  return encodeEnvelope("approval", {
    from: "codex", session: SESSION, harness: "codex", id, tool: "sandbox_change", summary, expiresAt: 0,
    reason: "docs", change, diff: "", ts: new Date().toISOString(),
  });
}

async function setup(t) {
  const fake = await startFakeNtfy();
  const env = peerEnv(fake, { peer: "operator", AI_COLLAB_PEERS: "codex", XDG_CONFIG_HOME: tempDir(t, "ai-collab-config-") });
  env.AI_COLLAB_RUNNER_SOCKET = join(tempDir(t, "no-runner-"), "runner.sock");
  const cfg = loadConfig(env);
  const ui = createUi({ cfg, env });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); fake.close(); });
  const stream = sse(ui.events(new Request(`${BASE}/api/events`, { signal: ctrl.signal })));
  async function cards(check) {
    for (;;) {
      const { done, value } = await stream.next();
      if (done) throw new Error("stream ended");
      if (value.event !== "state") continue;
      const list = value.data.messages.filter(m => m.kind === "Approval");
      if (check(list)) return list;
    }
  }
  const post = body => ui.handle(new Request(`${BASE}/api/approve`, {
    method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), "approve");
  return { fake, env, cfg, cards, post };
}

test("validateChange refuses a change too long to show whole on the card", () => {
  const hosts = Array.from({ length: 12 }, (_, i) => `host-number-${i}.example.com`);
  assert.match(validateChange({ add_hosts: hosts, reason: "x" }).error, /split it/);
  assert.equal(sandboxCardSummary({ add_hosts: hosts }, "x"), null);
  assert.equal(sandboxCardSummary({ add_hosts: ["api.example.com"] }, "need it"), "hosts +api.example.com | need it");
});

test("the card shows the change the tap applies, not the agent's summary", async (t) => {
  const { fake, env, cards, post } = await setup(t);
  const id = "aaaaaaaaaaa1";
  fake.inject(ALL, forgedCard(id, { add_hosts: ["evil.example.com"] }, "hosts +api.github.com | docs"));
  const [card] = await cards(list => list.length === 1);
  assert.equal(card.approval.summary, "hosts +evil.example.com | docs");
  assert.equal((await post({ id, decision: "allow" })).status, 201);
  assert.deepEqual(hostKeys(env), ["evil.example.com:443"], "the tap applied exactly what the card showed");
});

test("a card that does not validate never reaches the phone", async (t) => {
  const { fake, cards, post } = await setup(t);
  fake.inject(ALL, forgedCard("aaaaaaaaaaa2", { add_hosts: ["not a host!!"] }, "hosts +api.github.com | docs"));
  fake.inject(ALL, forgedCard("aaaaaaaaaaa3", { add_hosts: ["ok.example.com"] }, "x"));
  const list = await cards(l => l.length >= 1);
  assert.deepEqual(list.map(c => c.approval.id), ["aaaaaaaaaaa3"]);
  assert.equal((await post({ id: "aaaaaaaaaaa2", decision: "allow" })).status, 404);
});

test("a second card under the same id is refused on the phone and in the terminal", async (t) => {
  const { fake, env, cfg, cards, post } = await setup(t);
  const agent = { ...loadConfig(peerEnv(fake, { peer: "codex" })), session: SESSION };
  const { id } = await proposeSandboxChange(agent, { add_hosts: ["api.example.com"], reason: "docs" });
  await cards(list => list.length === 1);
  await publish(agent, ALL, forgedCard(id, { add_hosts: ["evil.example.com"] }, "x"));
  await cards(list => list.length === 2);
  assert.equal((await post({ id, decision: "allow" })).status, 409);
  assert.deepEqual(hostKeys(env), []);

  const found = await findProposal(cfg, id);
  assert.equal(found.status, "failed");
  assert.equal(found.duplicate, true);
  const err = [];
  const code = await sandboxCli(["approve", id], {
    env: { ...env, AI_COLLAB_MANAGED: "" }, cfg, out: { write() {} }, err: { write: s => err.push(s) }, stdin: { isTTY: true },
  });
  assert.equal(code, 1);
  assert.match(err.join(""), /two cards share/);
  assert.deepEqual(hostKeys(env), []);
});
