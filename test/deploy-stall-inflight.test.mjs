// Deploy holds for running turns but lets a stalled one pass: inFlight drops sessions idle past AI_COLLAB_STALL_MS.
import test from "node:test";
import assert from "node:assert/strict";
import { inFlight } from "../lib/deploy-tree.ts";

const reply = (...sessions) => ({ status: 200, body: { sessions } });

test("inFlight drops running sessions idle past the stall limit and keeps the rest", async () => {
  const now = Date.now();
  const request = async () => reply(
    { session: "codex#0000000000000001", status: "running", lastActivityAt: now },
    { session: "codex#0000000000000002", status: "running", lastActivityAt: now - 61_000 },
    { session: "codex#0000000000000003", status: "running" },
    { session: "codex#0000000000000004", status: "idle", lastActivityAt: now },
  );
  assert.deepEqual(await inFlight({ AI_COLLAB_STALL_MS: "60000" }, { request }), ["codex#0000000000000001", "codex#0000000000000003"]);
});

test("the stall limit defaults to 30 minutes", async () => {
  const now = Date.now();
  const request = async () => reply(
    { session: "codex#0000000000000001", status: "running", lastActivityAt: now - 29 * 60_000 },
    { session: "codex#0000000000000002", status: "running", lastActivityAt: now - 31 * 60_000 },
  );
  assert.deepEqual(await inFlight({}, { request }), ["codex#0000000000000001"]);
});
