// Phase 4 probe: propose a candidate surface edit, probe tasks under both guidances, adopt only Pareto-clean wins.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROBE_DEBUG_ROUNDS, parseJudge, parsePropose, probeCli, probeEnabled, probeLesson } from "../lib/probe.ts";
import { ensureSurface, logSurfaceEdit, readSurfaceFile, readSurfaceLog } from "../lib/harness-surface.ts";
import { lessonsDir, storeLessons } from "../lib/lessons.ts";

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "probe-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".ai-collab"), { recursive: true });
  writeFileSync(join(root, ".ai-collab", "tool-guidance.md"), "- poll CI before merging\n");
  ensureSurface(root);
  return root;
}

const on = { AI_COLLAB_PROBE: "on" };
const CANDIDATE = "- poll CI before merging\n- on a single failed run, read the failed log first\n";

// A fake model: answers by prompt role; records every prompt for assertions.
function fakeModel({ winner = "candidate", propose = CANDIDATE } = {}) {
  const prompts = [];
  const run = async (_file, argv) => {
    const prompt = String(argv.at(-1) ?? "");
    prompts.push(prompt);
    if (prompt.includes("Write the new full content")) return { code: 0, stdout: JSON.stringify({ content: propose, rationale: "adds the failed-log step" }), stderr: "" };
    if (prompt.includes("Two agents were given the same task")) return { code: 0, stdout: "```json\n" + JSON.stringify({ winner, evidence: "the candidate reads the log first" }) + "\n```", stderr: "" };
    if (prompt.includes("Guidance under test")) return { code: 0, stdout: prompt.includes("failed log") ? "read the failed log, then fix" : "rerun the whole suite", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected prompt" };
  };
  return { run, prompts };
}

const args = { project: "proj", harness: "claude", file: "tool-guidance.md", cue: "a CI run fails while others pass", lesson: "read the failed job log before calling it a flake" };

test("phase 4 is off unless named on", () => {
  assert.equal(probeEnabled({}), false);
  assert.equal(probeEnabled({ AI_COLLAB_PROBE: "on" }), true);
  assert.equal(probeEnabled({ AI_COLLAB_PROBE: "off" }), false);
});

test("a Pareto-clean win adopts: the file is written and the run is audited", async (t) => {
  const root = tempRoot(t);
  const { run } = fakeModel({ winner: "candidate" });
  const result = await probeLesson({ ...args, root, tasks: ["CI flipped red on one job"], env: on, run });
  assert.equal(result.adopted, true);
  assert.equal(readSurfaceFile(root, "tool-guidance.md").content, CANDIDATE);
  assert.equal(readSurfaceLog(root).at(-1).op, "probe");
  assert.match(readSurfaceLog(root).at(-1).note, /^adopted — won 1, lost 0, tied 0/);
});

test("a loss rejects and leaves the file untouched", async (t) => {
  const root = tempRoot(t);
  const { run } = fakeModel({ winner: "reference" });
  const result = await probeLesson({ ...args, root, tasks: ["CI flipped red on one job"], env: on, run });
  assert.equal(result.adopted, false);
  assert.equal(readSurfaceFile(root, "tool-guidance.md").content, "- poll CI before merging\n");
  assert.match(readSurfaceLog(root).at(-1).note, /^rejected — won 0, lost 1/);
});

test("one win and one loss is not Pareto-clean: rejected", async (t) => {
  const root = tempRoot(t);
  let judge = 0;
  const base = fakeModel();
  const run = async (file, argv) => {
    const prompt = String(argv.at(-1) ?? "");
    if (prompt.includes("Two agents")) { judge++; return { code: 0, stdout: JSON.stringify({ winner: judge === 1 ? "candidate" : "reference", evidence: "mixed" }), stderr: "" }; }
    return base.run(file, argv);
  };
  const result = await probeLesson({ ...args, root, tasks: ["task one", "task two"], env: on, run });
  assert.equal(result.adopted, false, "wins >= 1 but losses > 0");
  assert.equal(result.instances.length, 2);
});

test("a candidate identical to the current file is refused, and so is a disabled switch", async (t) => {
  const root = tempRoot(t);
  const { run } = fakeModel({ propose: "- poll CI before merging\n" });
  await assert.rejects(() => probeLesson({ ...args, root, tasks: ["t"], env: on, run }), /identical/);
  await assert.rejects(() => probeLesson({ ...args, root, tasks: ["t"], env: {}, run }), /phase 4 is off/);
});

test("parsers take fenced JSON and refuse unknown winners", () => {
  assert.deepEqual(parsePropose('prose {"content": "x\\n", "rationale": "r"} tail'), { content: "x\n", rationale: "r" });
  assert.ok("error" in parsePropose("no object"));
  assert.deepEqual(parseJudge('{"winner": "tie", "evidence": "same"}'), { winner: "tie", evidence: "same" });
  assert.ok("error" in parseJudge('{"winner": "maybe"}'));
});

test("the CLI prints per-instance verdicts and the outcome", async (t) => {
  const root = tempRoot(t);
  const { run } = fakeModel({ winner: "candidate" });
  const out = [];
  const code = await probeCli({
    cfg: { project: "proj", root },
    words: ["claude", "--file", "tool-guidance.md", "--cue", "one job fails", "--lesson", "read the log", "--task", "CI flipped red"],
    out: { write: (s) => out.push(s) }, err: { write: () => {} }, env: on, run,
  });
  assert.equal(code, 0);
  assert.match(out.join(""), /candidate CI flipped red/);
  assert.match(out.join(""), /adopted: tool-guidance\.md \(1 win \/ 0 lose \/ 0 tie\)/);
});

function tempState(t) {
  const stateDir = mkdtempSync(join(tmpdir(), "probe-state-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  return stateDir;
}

// The task strings the fake model was probed with, in order, reference and candidate passes collapsed.
function probedTasks(prompts) {
  return [...new Set(prompts.filter((p) => p.includes("Guidance under test")).map((p) => /Task: (.*)/.exec(p)[1]))];
}

test("--from-lesson builds instances from the cue, the evidence and the recurred verdicts", async (t) => {
  const root = tempRoot(t);
  const stateDir = tempState(t);
  storeLessons(lessonsDir(stateDir, "proj", "claude"), "claude", [{
    cue: "a CI run fails while others pass",
    lesson: "read the failed job log before calling it a flake",
    evidence: "the session reran the whole suite and called it a flake",
  }]);
  for (const [at, evidence] of [[10, "first recurrence"], [20, "second recurrence"], [30, "third recurrence"], [40, "fourth recurrence"]]) {
    logSurfaceEdit(root, { t: at, op: "verdict", path: "tool-guidance.md", verdict: "recurred", evidence });
  }
  logSurfaceEdit(root, { t: 50, op: "verdict", path: "memory/other.md", verdict: "recurred", evidence: "another file" });
  const { run, prompts } = fakeModel({ winner: "candidate" });
  const out = [];
  const code = await probeCli({
    cfg: { project: "proj", root, stateDir },
    // lessonKey folds case and punctuation, so the text may be restated.
    words: ["claude", "--file", "tool-guidance.md", "--from-lesson", "Read the failed job log BEFORE calling it a flake!", "--task", "an extra instance"],
    out: { write: (s) => out.push(s) }, err: { write: () => {} }, env: on, run,
  });
  assert.equal(code, 0);
  assert.deepEqual(probedTasks(prompts), [
    "When a CI run fails while others pass: the session reran the whole suite and called it a flake",
    "fourth recurrence", "third recurrence", "second recurrence",
    "an extra instance",
  ]);
  assert.match(out.join(""), /adopted: tool-guidance\.md \(5 win \/ 0 lose \/ 0 tie\)/);
});

test("--from-lesson on a lesson that is not stored errors and probes nothing", async (t) => {
  const root = tempRoot(t);
  const stateDir = tempState(t);
  const { run, prompts } = fakeModel();
  const err = [];
  const code = await probeCli({
    cfg: { project: "proj", root, stateDir },
    words: ["claude", "--file", "tool-guidance.md", "--from-lesson", "a lesson nobody stored"],
    out: { write: () => {} }, err: { write: (s) => err.push(s) }, env: on, run,
  });
  assert.equal(code, 2);
  assert.match(err.join(""), /no stored lesson/);
  assert.equal(prompts.length, 0);
});

test("the debug loop re-proposes with the judge's evidence and stops at the round cap", async (t) => {
  const root = tempRoot(t);
  const { run, prompts } = fakeModel({ winner: "reference" });
  const result = await probeLesson({ ...args, root, tasks: ["CI flipped red on one job"], env: on, run });
  assert.equal(result.adopted, false);
  assert.deepEqual(result.instances.map((i) => i.winner), ["reference"]);
  const proposals = prompts.filter((p) => p.includes("Write the new full content"));
  assert.equal(proposals.length, PROBE_DEBUG_ROUNDS);
  assert.ok(!prompts[0].includes("the candidate reads the log first"), "the first proposal has no debug evidence");
  for (const p of proposals.slice(1)) assert.match(p, /the candidate reads the log first/);
  const rounds = readSurfaceLog(root).filter((e) => e.op === "probe" && /^round \d/.test(String(e.note)));
  assert.deepEqual(rounds.map((e) => e.note.split(" ")[1]), ["1", "2", "3"]);
  assert.match(readSurfaceLog(root).at(-1).note, /^rejected — won 0, lost 1/);
});

test("a round-2 win re-proposes with the evidence, then the remaining instances run", async (t) => {
  const root = tempRoot(t);
  const prompts = [];
  const base = fakeModel();
  let judge = 0;
  const run = async (file, argv) => {
    const prompt = String(argv.at(-1) ?? "");
    prompts.push(prompt);
    if (prompt.includes("Two agents")) {
      judge++;
      const won = judge > 1;
      return { code: 0, stdout: JSON.stringify({ winner: won ? "candidate" : "reference", evidence: won ? "the candidate names the log" : "the candidate never names the failed log" }), stderr: "" };
    }
    return base.run(file, argv);
  };
  const result = await probeLesson({ ...args, root, tasks: ["CI flipped red on one job", "a second instance"], env: on, run });
  assert.equal(result.adopted, true);
  assert.deepEqual(result.instances.map((i) => [i.task, i.winner]), [["CI flipped red on one job", "candidate"], ["a second instance", "candidate"]]);
  const proposals = prompts.filter((p) => p.includes("Write the new full content"));
  assert.equal(proposals.length, 2);
  assert.match(proposals[1], /the candidate never names the failed log/);
});

test("a motivating loss after the cap skips the remaining instances", async (t) => {
  const root = tempRoot(t);
  const { run, prompts } = fakeModel({ winner: "reference" });
  const result = await probeLesson({ ...args, root, tasks: ["CI flipped red on one job", "a second instance"], env: on, run });
  assert.equal(result.adopted, false);
  assert.deepEqual(result.instances.map((i) => i.task), ["CI flipped red on one job"]);
  assert.ok(!prompts.some((p) => p.includes("a second instance")), "no turn probes the second instance");
});
