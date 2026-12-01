// A message body may be up to MAX_BODY_CHARS long. The 4000 cap existed for ntfy; the local bus takes 64 KB.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { createBusServer, openMemoryStore } from "../lib/bus.ts";
import { MAX_BODY_CHARS, SEND_MAX_BYTES, loadConfig } from "../lib/config.ts";
import { parseEnvelope, readInbox, sendMessage } from "../lib/messaging.ts";
import { tempDir } from "./helpers/tmp.mjs";

async function startBus(t) {
  const store = openMemoryStore();
  const bus = createBusServer({ store });
  const url = await bus.listen();
  t.after(async () => { await bus.close(); store.close(); });
  return url;
}

function peer(url, name) {
  return loadConfig({
    PATH: process.env.PATH, HOME: os.tmpdir(), AI_COLLAB_URL: url, AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: name,
    AI_COLLAB_PEERS: "alice,bob", AI_COLLAB_STATE_DIR: tempDir({ after }, "ai-collab-len-"), AI_COLLAB_TIMEOUT_MS: "2000",
  });
}

test("the body limit is past the old ntfy cap and the wire cap fits the bus's 64 KB after double escaping", () => {
  assert.ok(MAX_BODY_CHARS > 4000);
  assert.ok(SEND_MAX_BYTES * 2 + 1024 < 64 * 1024);
});

test("a body of MAX_BODY_CHARS characters is delivered whole", async (t) => {
  const url = await startBus(t);
  const body = "line of text ".repeat(Math.ceil(MAX_BODY_CHARS / 13)).slice(0, MAX_BODY_CHARS);
  await sendMessage(peer(url, "alice"), "bob", body);
  const [received] = await readInbox(peer(url, "bob"), { peek: true });
  assert.equal(received.body.length, MAX_BODY_CHARS);
  assert.equal(received.body, body);
});

test("a body of quotes near the encoded cap, which escape twice on the wire, still reaches the bus", async (t) => {
  const url = await startBus(t);
  const body = '"'.repeat(14000);
  await sendMessage(peer(url, "alice"), "bob", body);
  const [received] = await readInbox(peer(url, "bob"), { peek: true });
  assert.equal(received.body, body);
});

test("a body one character over the limit is refused", async (t) => {
  const url = await startBus(t);
  await assert.rejects(sendMessage(peer(url, "alice"), "bob", "a".repeat(MAX_BODY_CHARS + 1)), new RegExp(`${MAX_BODY_CHARS} characters`));
});

test("a body under the character limit but over the encoded byte limit is refused with the wire limit", async (t) => {
  const url = await startBus(t);
  await assert.rejects(sendMessage(peer(url, "alice"), "bob", "😀".repeat(MAX_BODY_CHARS / 2)), /-byte wire limit/);
});

test("parseEnvelope is unchanged for a long message", () => {
  const body = "x".repeat(MAX_BODY_CHARS);
  assert.equal(parseEnvelope(JSON.stringify({ v: 1, kind: "msg", from: "a", to: "b", body, ts: "2026-12-01T00:00:00Z" }))?.body, body);
});
