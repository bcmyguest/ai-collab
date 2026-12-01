import assert from "node:assert/strict";
import { test } from "node:test";
import { cueLabel } from "../web/lib/lessons-view.js";

test("a cue reads as one sentence after When, and an acronym keeps its case", () => {
  assert.equal(cueLabel({ cue: "Full test suite shows failures after a change" }), "When full test suite shows failures after a change");
  assert.equal(cueLabel({ cue: "When Delivering a patch" }), "When delivering a patch");
  assert.equal(cueLabel({ cue: "CI fails on main" }), "When CI fails on main");
  assert.equal(cueLabel({ cue: "a hook blocks the push" }), "When a hook blocks the push");
});
