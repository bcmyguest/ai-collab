// A tag that names a session but is not a valid session address (a short or mistyped label) is no @harness mention
// (docs/messaging.md "Who a broadcast wakes"): it must not wake every session of that harness.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionsAgent } from "../lib/messaging.ts";

const codex = { peer: "codex", session: "0123456789abcdef" };

test("a short session label is not a harness mention", () => {
  assert.equal(mentionsAgent("@codex#01234567 please look", codex), false);
});

test("a mistyped session label is not a harness mention", () => {
  assert.equal(mentionsAgent("@codex#0123456789abcdeX please look", { peer: "codex", session: "fedcba9876543210" }), false);
});

test("the valid forms still match", () => {
  assert.equal(mentionsAgent("@codex please look", codex), true);
  assert.equal(mentionsAgent("@codex#0123456789abcdef please look", codex), true);
});
