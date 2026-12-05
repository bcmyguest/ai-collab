// A send to a runner-held harness marked offline answers with the restart, and Wake on it restarts through the runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { writeState } from "../lib/state.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const NATIVE = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d";
const LABEL = sessionLabel(NATIVE);
const ADDRESS = `codex#${LABEL}`;
const base = "http://127.0.0.1:8797";
const post = (ui, action, body) => ui.handle(new Request(`${base}/api/${action}`, {
  method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
}), action);

test("a send to an offline runner-held harness offers the restart; Wake restarts it through the runner", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator", TEMMO_PEERS: "codex", stateDir: tempDir(fileEnd, "temmo-state-") });
  const cfg = loadConfig(env);
  const registry = join(cfg.stateDir, cfg.project, "registry");
  mkdirSync(registry, { recursive: true });
  writeState(join(registry, `${ADDRESS}.json`), {
    id: ADDRESS, sessionId: NATIVE, cwd: "/tmp", harness: "codex", event: "owned", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid),
  });
  const owned = { label: LABEL, address: ADDRESS, harness: "codex", nativeId: NATIVE, project: cfg.project, status: "idle", run: null, approvals: [] };
  writeOwned(cfg, { ...owned, down: { reason: "the codex app-server exited", at: Date.now() } });
  const restarts = [];
  const runner = () => ({ restart: async (address) => { restarts.push(address); writeOwned(cfg, owned); return { status: 200, body: { status: "restarted" } }; } });
  const ui = createUi({ cfg, env, runner });
  t.after(() => ui.close());

  const sent = await post(ui, "send", { target: ADDRESS, body: "are you there?" });
  assert.equal(sent.status, 201);
  const { wake } = await sent.json();
  assert.equal(wake.status, "offline");
  assert.equal(wake.restart, true);
  assert.match(wake.detail, /^the codex app-server exited; restart it/);

  const restarted = await post(ui, "wake", { target: ADDRESS });
  assert.equal(restarted.status, 200);
  assert.equal((await restarted.json()).status, "Restarting");
  assert.deepEqual(restarts, [ADDRESS]);
  const again = await post(ui, "wake", { target: ADDRESS });
  assert.equal((await again.json()).status, "online", "a restarted harness needs no second restart");
  assert.deepEqual(restarts, [ADDRESS]);
});
