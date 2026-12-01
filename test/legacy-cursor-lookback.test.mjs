import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { broadcastTopic, inboxTopic, loadConfig } from "../lib/config.ts";
import { claimInbox } from "../lib/messaging.ts";
import { readState, statePath, writeState } from "../lib/state.ts";

// An ntfy-era state file holds alphanumeric cursors no bus event carries. The bus answers an unknown cursor by
// replaying the topic from its oldest event, and seen ids from ntfy match nothing, so the claim took the oldest
// broadcasts as new.
test("a legacy ntfy cursor reads like first contact: only the last hour, not the whole topic", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake));
  const all = broadcastTopic(cfg.project);

  const realNow = Date.now;
  Date.now = () => realNow() - 3 * 3600_000;
  try {
    for (const n of [1, 2, 3]) fake.inject(all, `old ${n}`);
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(await claimInbox(cfg), []);

  const file = statePath(cfg);
  const state = readState(file);
  state.topics = { [all]: { id: "CTxG0bDoTnGD" }, [inboxTopic(cfg.project, cfg.peer)]: { id: "a1B2c3D4e5F6" } };
  state.seen = ["CTxG0bDoTnGD"];
  writeState(file, state);
  fake.inject(all, "fresh");

  assert.deepEqual((await claimInbox(cfg)).map((m) => m.body), ["fresh"]);
  assert.match(readState(file).topics[all].id, /^\d+$/, "the claim commits a bus cursor in place of the legacy one");
});
