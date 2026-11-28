// The session open in a thread view gets the operator's post even when the channel skipped it (docs/threads.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readerCopy } from "../lib/thread-listening.ts";

test("the open session gets a copy when the channel missed it, member or not", () => {
  assert.equal(readerCopy("opencode#2f54e901955f453d", new Set()), true);
  assert.equal(readerCopy("codex#0123456789abcdef", new Set(["codex#0123456789abcdef"])), false);
  assert.equal(readerCopy("all", new Set()), false);
});
