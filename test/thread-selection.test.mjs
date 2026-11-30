// The thread view's hash (docs/threads.md "Thread view"): level=thread&thread=<id> round-trips through
// selectionHash and parseSelection; anything else falls back to the project chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSelection, selectionHash } from "../web/lib/selection.js";

const ID = "th_00000000000000a1";

test("a thread selection round-trips through the hash", () => {
  const hash = selectionHash({ project: "demo", level: "thread", thread: ID });
  assert.equal(hash, `project=demo&level=thread&thread=${ID}`);
  assert.deepEqual(parseSelection(hash), { project: "demo", level: "thread", harness: "", session: "", tab: "chat", run: "", thread: ID });
});

test("a thread hash without a valid id opens the project chat", () => {
  for (const thread of ["", "not-a-thread", "th_abc", "th_000000000000000G"]) {
    const parsed = parseSelection(`project=demo&level=thread${thread ? `&thread=${thread}` : ""}`);
    assert.equal(parsed.level, "project");
    assert.equal("thread" in parsed, false);
  }
});

test("a thread selection carries no session, tab or run of its own", () => {
  const parsed = parseSelection(`project=demo&level=thread&thread=${ID}&session=claude%2328d7fa48c0ffee01&tab=raw&run=r1`);
  assert.equal(parsed.level, "thread");
  assert.equal(parsed.thread, ID);
  assert.equal(parsed.session, "");
  assert.equal(parsed.tab, "chat");
  assert.equal(parsed.run, "");
});

test("a thread selection without a project still names the thread", () => {
  const parsed = parseSelection(`level=thread&thread=${ID}`);
  assert.deepEqual(parsed, { project: "", level: "thread", harness: "", session: "", tab: "chat", run: "", thread: ID });
});
