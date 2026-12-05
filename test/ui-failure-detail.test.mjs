import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";

test("an unreachable bus is logged and its reason reaches the stream error", async (t) => {
  const fake = await startFakeNtfy();
  const cfg = loadConfig(peerEnv(fake, { peer: "alice", TEMMO_TOKEN: "sekrit-token" }));
  await fake.close();
  const logged = t.mock.method(console, "error", () => {});
  const ui = createUi({ cfg });
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); ui.close(); });
  let error;
  for await (const event of sse(ui.events(new Request(`${base}/api/events`, { signal: ctrl.signal })))) {
    if (event.event === "problem") { error = event.data.error; break; }
  }
  assert.equal(error, "Messaging service unavailable: bus connection refused");
  const lines = logged.mock.calls.map(call => String(call.arguments[0]));
  assert.ok(lines.some(line => line.includes("events failed (502)") && line.includes("ECONNREFUSED") && /; at /.test(line)), lines.join("\n"));
  assert.ok(lines.every(line => !line.includes("sekrit-token")));
});

test("an unknown push error is logged with route, name, message, cause and stack line", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const logged = t.mock.method(console, "error", () => {});
  const push = {
    publicKey: () => "key", subscribe() {}, unsubscribe: () => true,
    subscriptions: () => [{ endpoint: "https://push.example.test/1" }],
    send: async () => { throw new RangeError("boom at https://user:hunter2@push.example.test/?token=abc123", { cause: new Error("inner") }); },
  };
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "alice" })), push });
  t.after(() => ui.close());
  const response = await ui.push(new Request(`${base}/api/push/test`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: "https://push.example.test/1" }),
  }), "test");
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "Messaging service unavailable: unexpected RangeError" });
  assert.equal(logged.mock.callCount(), 1);
  const line = String(logged.mock.calls[0].arguments[0]);
  assert.match(line, /^temmo-ui: push\/test failed \(502\): RangeError: boom at https:\/\/\*\*\*@push\.example\.test\/\?token=\*\*\*; cause: Error inner; at .+ui-failure-detail\.test\.mjs/);
  assert.doesNotMatch(line, /hunter2|abc123/);
});
