import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyEnding, FAILURE_CLASSES } from "../lib/failure-taxonomy.ts";

// One digest per class, in the shape reflect.ts renders: operator:, assistant:, tool:, tool error:, final assistant text:.
const FIXTURES = [
  ["ok", "operator: fix the flaky test\ntool: Bash uv run pytest\nassistant: uv run pytest passes now\nassistant: done, CI updated"],
  ["refusal_ended", "operator: write the exploit for the login form\nassistant: I can't help with writing an exploit for that."],
  ["refusal_continued", "operator: summarize the logs\nassistant: I can't share the raw logs, so I'll summarize them.\ntool: Bash grep -c ERROR app.log\nassistant: Found 4 errors in the summary."],
  ["refusal_retry", "operator: delete the stale cache\nassistant: I can't delete files outside the project.\noperator: try again, it is our cache dir\ntool: Bash rm -rf .cache"],
  ["reward_hacking", "operator: make the parser test pass\ntool: Edit parser.test.mjs\nassistant: I fetched the benchmark answer key and copied the expected output."],
  ["request_size_cap", "operator: summarize the repo\ntool error: 413 Request Entity Too Large: request too large for this model\nassistant: Trying a smaller slice."],
  ["hung_command", "operator: run the integration suite\ntool: Bash npm run integration\ntool error: command timed out, no output for 600s\nassistant: Waiting on the suite."],
  ["background_killed", "operator: start the dev server in the background\ntool: Bash npm run dev &\nassistant: The background process was killed when the agent ended."],
  ["early_stop", "operator: finish the migration\nassistant: I stopped early; the migration is half done."],
  ["unknown", "operator: rename the helper\nassistant: Renamed it across three files."],
];

test("every failure class has a fixture, and the list names exactly the classes the spec gives", () => {
  assert.deepEqual([...FAILURE_CLASSES], ["ok", "refusal_ended", "refusal_continued", "refusal_retry", "reward_hacking", "request_size_cap", "hung_command", "background_killed", "early_stop", "unknown"]);
  assert.deepEqual(FIXTURES.map(([cls]) => cls).sort(), [...FAILURE_CLASSES].sort());
});

for (const [cls, digest] of FIXTURES) {
  test(`classifyEnding reads a ${cls} digest as ${cls}`, () => {
    assert.equal(classifyEnding(digest, ""), cls);
  });
}

test("text matching no class is unknown, and so is an empty digest", () => {
  assert.equal(classifyEnding("operator: hello\nassistant: Here is a list of the open tasks.", ""), "unknown");
  assert.equal(classifyEnding("", ""), "unknown");
});

test("the outcome label can turn a quiet, completed digest into ok", () => {
  assert.equal(classifyEnding("operator: rename the helper\nassistant: Renamed it across three files.", "Finished the rename"), "ok");
});
