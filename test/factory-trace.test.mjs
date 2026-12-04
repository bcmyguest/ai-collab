import assert from "node:assert/strict";
import { test } from "node:test";
import { compileTrace } from "../lib/pattern-compiler.ts";
import { BUILT_IN_PATTERNS } from "../lib/catalog/patterns.ts";
import { parseDot } from "../lib/catalog/dot.ts";

const def = (name) => {
  const pattern = BUILT_IN_PATTERNS[name];
  return { name, roles: pattern.roles.map((role) => ({ ...role })), handoffs: pattern.handoffs.map((handoff) => ({ ...handoff })) };
};
const at = (role, index, event) => ({ role, index, event });
const entered = (log) => log.steps.filter((step) => step.step === "enter" || step.step === "done").map((step) => (step.step === "done" ? "done" : `${step.role}#${step.index}`));
const lane = (index, ...events) => events.map((event) => at(event === "claimed" || event === "round over" ? "lane" : "feature", index, event));

test("factory: the PM starts three lanes, each lane runs features as child runs, and a round ends at the PM", () => {
  const log = compileTrace(def("factory"), [
    "backlog ready",
    ...lane(0, "claimed", "done", "claimed", "failed"), ...lane(1, "claimed", "done"), ...lane(2, "claimed", "done"),
    ...lane(0, "round over"), ...lane(1, "round over"),
  ]);
  assert.equal(log.status, "running");
  assert.deepEqual(log.steps.filter((step) => step.step === "enter" && step.role === "feature").map((step) => step.index), [0, 0, 1, 2]);
  // Two lanes waiting at the fan-in do not wake the PM; the third does.
  assert.equal(entered(log).filter((item) => item === "pm#0").length, 1);
  const closed = compileTrace(def("factory"), [
    "backlog ready", ...lane(0, "claimed", "done", "round over"), ...lane(1, "round over"), ...lane(2, "round over"),
  ]);
  assert.equal(entered(closed).at(-1), "pm#0");
});

test("factory: blitz gating; while the blitz runs no lane is live, and lanes restart only after the PM gets it back", () => {
  const log = compileTrace(def("factory"), [
    "backlog ready", ...[0, 1, 2].flatMap((index) => lane(index, "claimed", "done", "round over")),
    at("pm", 0, "blitz due"),
  ]);
  assert.equal(log.status, "running");
  assert.equal(log.active, "blitz");
  // A lane cannot claim while the blitz holds the run.
  const blocked = compileTrace(def("factory"), [
    "backlog ready", ...[0, 1, 2].flatMap((index) => lane(index, "claimed", "done", "round over")),
    at("pm", 0, "blitz due"), at("lane", 0, "claimed"),
  ]);
  assert.equal(blocked.status, "refused");
  const resumed = compileTrace(def("factory"), [
    "backlog ready", ...[0, 1, 2].flatMap((index) => lane(index, "claimed", "done", "round over")),
    at("pm", 0, "blitz due"), at("blitz", 0, "done"), at("pm", 0, "release due"), at("release", 0, "done"),
    at("pm", 0, "direction due"), at("ceo", 0, "course set"), at("pm", 0, "backlog ready"), at("lane", 1, "claimed"),
  ]);
  assert.equal(resumed.status, "running");
  assert.deepEqual(entered(resumed).slice(-10), ["blitz#0", "pm#0", "release#0", "pm#0", "ceo#0", "pm#0", "lane#0", "lane#1", "lane#2", "feature#1"]);
});

test("factory: stop ends the run once a round has closed", () => {
  const log = compileTrace(def("factory"), [
    "backlog ready", ...[0, 1, 2].flatMap((index) => lane(index, "round over")), at("pm", 0, "stop"),
  ]);
  assert.equal(log.status, "done");
});

test("feature: Haiku builds, Opus approves", () => {
  const log = compileTrace(def("feature"), ["built", "approved"]);
  assert.equal(log.status, "done");
  assert.deepEqual(entered(log), ["engineer#0", "reviewer#0", "done"]);
});

test("feature: one round of changes, then a second rejection escalates to the Opus senior, who builds and gets approved", () => {
  const log = compileTrace(def("feature"), ["built", "changes", "built", "escalate", "built", "approved"]);
  assert.equal(log.status, "done");
  assert.deepEqual(entered(log), ["engineer#0", "reviewer#0", "engineer#0", "reviewer#0", "senior#0", "reviewer#0", "done"]);
  const harness = Object.fromEntries(BUILT_IN_PATTERNS.feature.roles.map((role) => [role.id, role.model]));
  assert.deepEqual(harness, { engineer: "claude-haiku-5-5", reviewer: "claude-opus-5-5", senior: "claude-opus-5-5" });
});

test("feature: a second changes overflows to escalate, so the senior takes over without the reviewer choosing it", () => {
  const log = compileTrace(def("feature"), ["built", "changes", "built", "changes", "built", "approved"]);
  assert.equal(log.status, "done");
  assert.deepEqual(entered(log), ["engineer#0", "reviewer#0", "engineer#0", "reviewer#0", "senior#0", "reviewer#0", "done"]);
});

test("overflow: needs a cap and names another event from the same role; without overflow a cap still refuses", () => {
  const graph = (attrs) => `digraph t { a [agent="claude"]; b [agent="claude"]; c [agent="claude"]; a -> b [on="go"]; b -> a [on="back", ${attrs}]; b -> c [on="up"]; c -> done [on="ok"]; b -> done [on="fin"]; }`;
  assert.throws(() => parseDot(graph('overflow="up"')), /overflow needs a cap/);
  assert.throws(() => parseDot(graph('cap=1, overflow="nope"')), /overflow "nope" is not an event from "b"/);
  assert.throws(() => parseDot(graph('cap=1, overflow="back"')), /overflow "back" is not an event from "b"/);
  assert.throws(() => parseDot(`digraph t { a [agent="claude"]; b [agent="claude"]; a -> b [on="go"]; b -> a [on="x", cap=1, overflow="y"]; b -> a [on="y", cap=1, overflow="x"]; b -> done [on="fin"]; }`), /chain one step only/);
  assert.equal(parseDot(graph('cap=1, overflow="up"')).edges.find((edge) => edge.on === "back").overflow, "up");
  const plain = def("feature");
  delete plain.handoffs.find((handoff) => handoff.on === "changes").overflow;
  const log = compileTrace(plain, ["built", "changes", "built", "changes"]);
  assert.equal(log.status, "refused");
  assert.match(log.reason, /cap of 1/);
});

test("feature: a stuck engineer hands over to the senior without a review", () => {
  const log = compileTrace(def("feature"), ["stuck", "built", "approved"]);
  assert.deepEqual(entered(log), ["engineer#0", "senior#0", "reviewer#0", "done"]);
});

test("blitz: sweep alone, or sweep then an architecture review", () => {
  assert.deepEqual(entered(compileTrace(def("blitz"), ["swept"])), ["sweeper#0", "done"]);
  assert.deepEqual(entered(compileTrace(def("blitz"), ["review due", "reviewed"])), ["sweeper#0", "architect#0", "done"]);
});

test("release: one Haiku check ends the run either way", () => {
  assert.equal(compileTrace(def("release"), ["checked"]).status, "done");
  assert.equal(compileTrace(def("release"), ["wrong"]).status, "done");
});

test("a call node names its pattern, takes no agent, and leaves only on done or failed", () => {
  const team = parseDot('digraph "t" { a [agent="claude", prompt="x"]; b [pattern="feature", prompt="y"]; a -> b [on="go"]; b -> done [on="done"]; }');
  assert.equal(team.nodes[1].pattern, "feature");
  assert.throws(() => parseDot('digraph "t" { a [agent="claude", prompt="x"]; b [pattern="feature", prompt="y"]; a -> b [on="go"]; b -> done [on="finished"]; }'), /leaves only on "done" or "failed"/);
  assert.throws(() => parseDot('digraph "t" { b [pattern="feature", agent="claude", prompt="y"]; b -> done [on="done"]; }'), /takes no agent/);
});
