// Deriving the pad's changes and verification lines from real adapter tool-call event shapes
// (docs/roadmap.md stage 3, piece 3): Claude, Codex and OpenCode payloads, dedup, and latest-result-per-command.
import test from "node:test";
import assert from "node:assert/strict";
import { EventType } from "@ag-ui/core";
import { createPadActivity, takeLines, trackEvent } from "../lib/pad-activity.ts";

// One tool call and its result, as the runner's onEvent sees them after each adapter's emit.
function run(a, name, delta, { content = "", failed = false } = {}) {
  trackEvent(a, { type: EventType.TOOL_CALL_CHUNK, toolCallId: "c1", toolCallName: name, delta });
  trackEvent(a, {
    type: EventType.TOOL_CALL_RESULT, toolCallId: "c1", messageId: "c1:result", role: "tool", content,
    metadata: { aiCollab: { toolCallName: name, failed } },
  });
}

test("a Claude Edit and Write become one Edited and one Wrote line each", () => {
  const a = createPadActivity();
  // runner/adapters/claude.ts:161: delta is the whole tool input as pretty JSON, field file_path.
  run(a, "Edit", JSON.stringify({ file_path: "lib/pad.ts", old_string: "a", new_string: "b" }, null, 2),
    { content: "The file lib/pad.ts has been updated successfully." });
  assert.deepEqual(takeLines(a).changes, ["Edited lib/pad.ts"]);
  run(a, "Write", JSON.stringify({ file_path: "lib/pad-new.ts", content: "x" }, null, 2), { content: "File created successfully" });
  assert.deepEqual(takeLines(a).changes, ["Wrote lib/pad-new.ts"]);
});

test("a Claude Bash git commit keeps its -m subject; a failed one is not a change", () => {
  const a = createPadActivity();
  run(a, "Bash", JSON.stringify({ command: 'git add -A && git commit -m "feat: pad writer"' }, null, 2), { content: "[main 1a2b3c4] feat: pad writer" });
  assert.deepEqual(takeLines(a).changes, ["Committed: feat: pad writer"]);
  run(a, "Bash", JSON.stringify({ command: "git commit -m 'wip'" }, null, 2), { content: "nothing added to commit", failed: true });
  assert.deepEqual(takeLines(a).changes, [], "a commit that did not run is not a change");
});

test("a Claude Bash test run records pass and fail counts from the TAP summary", () => {
  const a = createPadActivity();
  run(a, "Bash", JSON.stringify({ command: "timeout 120 node --test --test-timeout=60000 test/pad.test.mjs" }, null, 2),
    { content: "# Subtest: pad\nok 1 - pad\n# tests 12\n# pass 11\n# fail 1" });
  assert.deepEqual(takeLines(a).verification, ["timeout 120 node --test --test-timeout=60000 test/pad.test.mjs: 11 passed, 1 failed"]);
});

test("a Codex fileChange and commandExecution use the adapter's Edit and Bash shapes", () => {
  const a = createPadActivity();
  // runner/adapters/codex.ts:246-247: fileChange becomes Edit with { changes: [{ path }] }; compact JSON delta.
  run(a, "Edit", JSON.stringify({ changes: [{ path: "src/a.ts", kind: "update" }] }), { content: "" });
  assert.deepEqual(takeLines(a).changes, ["Edited src/a.ts"]);
  // codex.ts:245: commandExecution becomes Bash with { command }; the spec reporter prints "ℹ pass N".
  run(a, "Bash", JSON.stringify({ command: "npm test" }), { content: "ℹ tests 42\nℹ pass 40\nℹ fail 2", failed: true });
  assert.deepEqual(takeLines(a).verification, ["npm test: 40 passed, 2 failed"]);
});

test("a Codex exec script is read as its quoted command", () => {
  const a = createPadActivity();
  // codex.ts:262: the exec custom tool's delta is the raw script string, not JSON; the quoted command carries the signal.
  run(a, "exec", 'const r = await shell("npm run lint"); text(r)', { content: "no issues" });
  assert.deepEqual(takeLines(a).verification, ["npm run lint: passed"]);
});

test("an OpenCode edit and bash use lowercase names and the filePath field", () => {
  const a = createPadActivity();
  // runner/adapters/opencode.ts:251: name from the service event, delta is compact JSON; edit takes filePath.
  run(a, "edit", JSON.stringify({ filePath: "src/b.ts", oldString: "x", newString: "y" }), { content: "Edit applied successfully." });
  assert.deepEqual(takeLines(a).changes, ["Edited src/b.ts"]);
  run(a, "bash", JSON.stringify({ command: "npm run typecheck" }), { content: "", failed: true });
  assert.deepEqual(takeLines(a).verification, ["npm run typecheck: failed"]);
});

test("an apply_patch envelope lists each file it touches", () => {
  const a = createPadActivity();
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** Add File: src/b.ts\n+hi\n*** End Patch";
  run(a, "apply_patch", JSON.stringify({ command: patch }), { content: "Success" });
  assert.deepEqual(takeLines(a).changes, ["Edited src/a.ts", "Edited src/b.ts"]);
});

test("a repeated file moves to the end and a repeated command keeps only its latest result", () => {
  const a = createPadActivity();
  run(a, "Edit", JSON.stringify({ file_path: "a.ts" }));
  run(a, "Edit", JSON.stringify({ file_path: "b.ts" }));
  run(a, "Edit", JSON.stringify({ file_path: "a.ts" }));
  assert.deepEqual(a.changes, ["Edited b.ts", "Edited a.ts"], "the newest line sits last");
  run(a, "Bash", JSON.stringify({ command: "npm test" }), { content: "# pass 1\n# fail 3", failed: true });
  run(a, "Bash", JSON.stringify({ command: "npm test" }), { content: "# pass 4\n# fail 0" });
  assert.deepEqual(takeLines(a).verification, ["npm test: 4 passed, 0 failed"], "only the latest result per command survives");
});

test("plain commands and non-test tools are not activity", () => {
  const a = createPadActivity();
  run(a, "Bash", JSON.stringify({ command: "ls -la" }));
  run(a, "Bash", JSON.stringify({ command: "git status" }));
  run(a, "read", JSON.stringify({ filePath: "src/a.ts" }), { content: "file text" });
  assert.deepEqual(takeLines(a), { changes: [], verification: [] });
});

test("takeLines drains the buffers so a flush writes each line once", () => {
  const a = createPadActivity();
  run(a, "Edit", JSON.stringify({ file_path: "a.ts" }));
  run(a, "Bash", JSON.stringify({ command: "pytest -q" }), { content: "5 passed in 0.10s" });
  const first = takeLines(a);
  assert.deepEqual([first.changes, first.verification], [["Edited a.ts"], ["pytest -q: 5 passed"]]);
  assert.deepEqual(takeLines(a), { changes: [], verification: [] });
});
