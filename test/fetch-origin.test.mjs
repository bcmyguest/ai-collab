// fetch_origin: the sandbox's request envelope and the runner's answer this side waits for.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { fetchOriginEnd, requestFetchOrigin, waitForFetchOrigin } from "../lib/fetch-origin.ts";
import { publish } from "../lib/messaging.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const ALL = "ai-collab-demo--to--all";
const SESSION = "aabbccddeeff0011";
const SHA = "0".repeat(40);

const envelopes = (fake, kind) => fake.state.publishes
  .map(p => { try { return { ...parseWireEnvelope(p.message), topic: p.topic }; } catch { return null; } })
  .filter(e => e?.kind === kind);

const agent = fake => ({ ...loadConfig(peerEnv(fake, { peer: "codex" })), session: SESSION });

test("requestFetchOrigin publishes the request with the ref and returns its id", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const id = await requestFetchOrigin(agent(fake), { ref: "feature/x" });
  const [req] = envelopes(fake, "fetch-origin");
  assert.equal(req.id, id);
  assert.match(id, /^[a-f0-9]{12}$/);
  assert.equal(req.topic, ALL);
  assert.equal(req.from, "codex");
  assert.equal(req.session, SESSION);
  assert.equal(req.ref, "feature/x");
});

test("requestFetchOrigin defaults to main and refuses path games", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = agent(fake);
  await requestFetchOrigin(cfg);
  assert.equal(envelopes(fake, "fetch-origin")[0].ref, "main");
  await assert.rejects(() => requestFetchOrigin(cfg, { ref: "../evil" }), /invalid ref/);
  await assert.rejects(() => requestFetchOrigin(cfg, { ref: "-flag" }), /invalid ref/);
  await assert.rejects(() => requestFetchOrigin({ ...cfg, session: "" }), /session label/);
});

test("waitForFetchOrigin returns the runner's done answer", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = agent(fake);
  const runner = { ...loadConfig(peerEnv(fake, { peer: "operator" })), session: "" };
  const id = await requestFetchOrigin(cfg);
  setTimeout(() => publish(runner, ALL, fetchOriginEnd(runner, id, "done", { sha: SHA, count: 3 })), 50);
  assert.deepEqual(await waitForFetchOrigin(cfg, id, { seconds: 5 }), { id, status: "done", sha: SHA, count: 3 });
});

test("waitForFetchOrigin reports failed, and pending when no answer arrives", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = agent(fake);
  const id = await requestFetchOrigin(cfg);
  await publish(cfg, ALL, fetchOriginEnd(cfg, id, "failed", { why: "no sandbox clone" }));
  assert.deepEqual(await waitForFetchOrigin(cfg, id, { seconds: 5 }), { id, status: "failed", why: "no sandbox clone" });
  assert.deepEqual(await waitForFetchOrigin(cfg, "ffffffffffff", { seconds: 1 }), { id: "ffffffffffff", status: "pending" });
});
