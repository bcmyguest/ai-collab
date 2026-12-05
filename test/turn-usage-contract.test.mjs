import test from "node:test";
import assert from "node:assert/strict";
import { EventType } from "@ag-ui/core";
import { TURN_USAGE, eventProblem } from "../runner/contract.ts";

const tok = { input: 1, cw5: 2, cw1: 0, cacheRead: 3, output: 4 };
const usage = (value) => ({ type: EventType.CUSTOM, name: TURN_USAGE, value });

test("a turn usage sample with a key, a known role and counts is accepted", () => {
  assert.equal(eventProblem(usage({ key: "msg_1", role: "subagent", model: "claude-haiku-5-5", tok })), null);
  assert.equal(eventProblem(usage({ key: "response:1", role: "main", model: null, tok })), null);
});

test("a turn usage sample with a bad key, role or count is refused", () => {
  assert.equal(eventProblem(usage({ key: "", role: "main", model: null, tok })), "invalid turn usage");
  assert.equal(eventProblem(usage({ key: "k", role: "driver", model: null, tok })), "invalid turn usage");
  assert.equal(eventProblem(usage({ key: "k", role: "main", model: null, tok: { ...tok, output: -1 } })), "invalid turn usage");
  assert.equal(eventProblem(usage({ key: "k", role: "main", model: null, tok: { ...tok, cw1: 1.5 } })), "invalid turn usage");
  assert.equal(eventProblem(usage({ key: "k", role: "main", model: null })), "invalid turn usage");
});
