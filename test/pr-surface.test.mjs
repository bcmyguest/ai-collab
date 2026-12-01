// The create-PR card: its A2UI operations while open and closed, and the answer mapping back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { prAnswer, prOperations, prOutcome, prSurfaceId, prSurfaceOf } from "../web/lib/a2ui-pr.js";

const ID = "0123456789ab";
const componentsOf = ops => ops.find(op => op.updateComponents).updateComponents.components;

test("an open request shows the note and Create PR and Dismiss buttons", () => {
  const components = componentsOf(prOperations({ id: ID, harness: "codex", note: "npm test: 42 passing", from: "codex#aabbccddeeff0011" }));
  const byId = Object.fromEntries(components.map(c => [c.id, c]));
  assert.equal(byId.note.text, "npm test: 42 passing");
  assert.equal(byId.from.text, "From codex#aabbccddeeff0011");
  assert.deepEqual(components.filter(c => c.component === "Button").map(b => [b.action.event.name, b.action.event.context.id]), [["dismiss", ID], ["create-pr", ID]]);
  assert.equal(prOutcome({ id: ID }), "");
});

test("a closed request shows its outcome instead of buttons", () => {
  const created = JSON.stringify(prOperations({ id: ID, state: "allowed", url: "https://github.com/o/r/pull/21" }));
  assert.ok(!created.includes('"Button"'));
  assert.match(created, /Opened https:\/\/github\.com\/o\/r\/pull\/21/);
  assert.equal(prOutcome({ id: ID, state: "skipped" }), "Dismissed");
  assert.equal(prOutcome({ id: ID, state: "cancelled", why: "the thread has no branch" }), "Could not open: the thread has no branch");
});

test("prAnswer maps the card's actions and refuses foreign surfaces and malformed ids", () => {
  assert.deepEqual(prAnswer({ surfaceId: "pr-" + ID, name: "create-pr", context: { id: ID } }), { id: ID, decision: "create" });
  assert.deepEqual(prAnswer({ surfaceId: "pr-" + ID, name: "dismiss", context: { id: ID } }), { id: ID, decision: "dismiss" });
  assert.equal(prAnswer({ surfaceId: "approval-" + ID, name: "create-pr", context: { id: ID } }), null);
  assert.equal(prAnswer({ surfaceId: "pr-" + ID, name: "decide", context: { id: ID, decision: "allow" } }), null);
  assert.equal(prAnswer({ surfaceId: "pr-x", name: "dismiss", context: { id: "not-hex" } }), null);
});

test("prSurfaceOf builds a surface only for CreatePr entries with a valid id", () => {
  assert.equal(prSurfaceOf({ kind: "CreatePr", createPr: { id: ID } }).id, prSurfaceId(ID));
  assert.equal(prSurfaceOf({ kind: "Message", createPr: { id: ID } }), null);
  assert.equal(prSurfaceOf({ kind: "CreatePr", createPr: { id: "zz" } }), null);
  assert.equal(prSurfaceOf({ kind: "Message", body: "hi" }), null);
});
