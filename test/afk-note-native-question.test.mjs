import assert from "node:assert/strict";
import { test } from "node:test";
import { modeNote } from "../lib/mode.ts";

// An agent that asked through Cursor's own AskQuestion while the operator was away got no answer: the dialog never reaches the phone.
test("the AFK on and quiet notes tell an agent that Cursor's AskQuestion never reaches the phone", () => {
  for (const mode of ["on", "quiet"]) assert.match(modeNote(mode, { session: "abc" }), /Cursor's own AskQuestion tool shows only in the terminal and never reaches the phone: ask through ask_question/);
  assert.doesNotMatch(modeNote("off"), /AskQuestion/);
});
