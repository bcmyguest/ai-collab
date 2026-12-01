import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

test("closing the UI ends every open event stream, so the HTTP server can finish its close", { timeout: 10000 }, async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator" });
  const ui = createUi({ cfg: loadConfig(env), env });
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const response = ui.events(new Request("http://127.0.0.1:8795/api/events", { signal: ctrl.signal }));
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  await reader.read();

  ui.close();
  const ended = (async () => { for (;;) if ((await reader.read()).done) return true; })();
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), 2000).unref());
  assert.equal(await Promise.race([ended, timeout]), true, "the stream ended once the UI closed");
});
