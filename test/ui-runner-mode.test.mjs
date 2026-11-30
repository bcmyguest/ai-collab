// The snapshot gives a runner-held session its mode and place, so the Actions menu's /mode matches the approval card.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { writeState } from "../lib/state.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";

const BASE = "http://127.0.0.1:8795";
const ID = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a71";

test("the snapshot gives a runner-held session its mode and place, and a terminal session none", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "operator", AI_COLLAB_PEERS: "operator,claude" }));
  const ui = createUi({ cfg, runner: () => ({}) });
  t.after(() => ui.close());
  const label = sessionLabel(ID);
  const address = "claude#" + label;
  writeState(join(cfg.stateDir, cfg.project, "registry", address + ".json"), { id: address, sessionId: ID, cwd: "/tmp", harness: "claude", seenAt: Date.now() });
  const view = async () => (await firstUpdate(ui.events(new Request(BASE + "/api/events?session=" + encodeURIComponent(address))), "state")).agents.find((agent) => agent.id === address);
  assert.equal((await view()).runnerMode, undefined);
  writeOwned(cfg, { label, address, harness: "claude", status: "idle", model: "opus", permissionMode: "full-access", place: "openshell" });
  assert.deepEqual((await view()).runnerMode, { current: "full-access", place: "openshell" });
});
