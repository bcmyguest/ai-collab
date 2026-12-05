import assert from "node:assert/strict";
import { test } from "node:test";
import { compileTrace } from "../lib/pattern-compiler.ts";
import { BUILT_IN_PATTERNS } from "../lib/catalog/patterns.ts";

const def = (name) => {
  const pattern = BUILT_IN_PATTERNS[name];
  return { name, roles: pattern.roles.map((role) => ({ ...role })), handoffs: pattern.handoffs.map((handoff) => ({ ...handoff })) };
};
const at = (role, index, event) => ({ role, index, event });
const entered = (log) => log.steps.filter((step) => step.step === "enter" || step.step === "done").map((step) => (step.step === "done" ? "done" : `${step.role}#${step.index}`));

test("antimemetics: the head removes, the reviewer declines or promotes, and the head finishes", () => {
  const log = compileTrace(def("antimemetics"), ["ready for review", "declined", "ready for review", "promoted", "finished"]);
  assert.equal(log.status, "done");
  assert.deepEqual(entered(log), ["head#0", "reviewer#0", "head#0", "reviewer#0", "head#0", "done"]);
});

test("antimemetics: every role runs on Opus", () => {
  for (const role of BUILT_IN_PATTERNS.antimemetics.roles) assert.match(role.model, /opus/);
});

test("factory: after a blitz the PM calls antimemetics, and the PM gets the run back", () => {
  const log = compileTrace(def("factory"), [
    at("pm", 0, "blitz due"), at("blitz", 0, "done"), at("pm", 0, "cleanup due"), at("antimemetics", 0, "done"), at("pm", 0, "release due"),
  ]);
  assert.equal(log.status, "running");
  assert.deepEqual(entered(log), ["pm#0", "blitz#0", "pm#0", "antimemetics#0", "pm#0", "release#0"]);
});

test("factory: a failed antimemetics run returns to the PM", () => {
  const log = compileTrace(def("factory"), [at("pm", 0, "blitz due"), at("blitz", 0, "done"), at("pm", 0, "cleanup due"), at("antimemetics", 0, "failed")]);
  assert.equal(log.active, "pm");
});
