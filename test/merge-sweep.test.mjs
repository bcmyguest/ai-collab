import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeSweep, parsePolicy, needsOperator, openFindings } from "../lib/merge-sweep.ts";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
// The shipped mode is live; each test pins the mode it checks.
const live = POLICY.replace(/"mode": "\w+"/, '"mode": "live"');
const shadow = POLICY.replace(/"mode": "\w+"/, '"mode": "shadow"');
const sha = (c) => c.repeat(40);
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
const added = (filename, lines = 10) => ({ filename, status: "added", additions: lines, deletions: 0 });
const modified = (filename, lines = 10) => ({ filename, status: "modified", additions: lines, deletions: 0 });

function fakes({ prs, policy = live, files = {}, tasks: list }) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === "git" && argv[0] === "show") return { status: 0, stdout: policy, stderr: "" };
    if (file === "gh" && argv[1] === "list") return { status: 0, stdout: JSON.stringify(prs), stderr: "" };
    if (file === "gh" && argv[0] === "api") {
      const number = Number(/pulls\/(\d+)\/files/.exec(argv[2])[1]);
      return { status: 0, stdout: (files[number] ?? []).map((item) => JSON.stringify(item)).join("\n"), stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const updates = [];
  const tasks = { list: () => list, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
  return { run, tasks, runOf: feature, calls, updates };
}
const feature = (id) => ({ id, instances: { engineer: ["run:feat#engineer"], reviewer: ["run:feat#reviewer"] } });
const pr = (n, c, extra = {}) => ({ number: n, headRefName: `team/featrun${n}`, headRefOid: sha(c), isDraft: true, statusCheckRollup: green, ...extra });
const approved = (id, c, { progress = [], ...extra } = {}) => ({ id, progress: [{ by: "run:feat#reviewer", text: `approved ${sha(c)}` }, ...progress], ...extra });
const actions = async (f) => (await mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: f.runOf, run: f.run })).map((item) => item.action);
const ran = (f, text) => f.calls.some((call) => call.join(" ") === text);

test("an approved low-risk PR on a green head merges by rebase on that head, and its task moves to done", async () => {
  const f = fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts"), added("test/foo-new.test.mjs")] }, tasks: [approved("foo", "a")] });
  assert.deepEqual(await actions(f), ["merged"]);
  assert.ok(ran(f, "gh pr ready 7"));
  assert.ok(ran(f, `gh pr merge 7 --rebase --match-head-commit ${sha("a")}`));
  assert.equal(f.updates[0][1].status, "done");
});

test("shadow mode logs would merge, would ask and would withdraw and writes nothing; disabled does nothing", async () => {
  const f = fakes({ policy: shadow, prs: [pr(7, "a"), pr(8, "b"), pr(9, "c", { isDraft: false })], files: { 7: [modified("lib/foo.ts")], 8: [modified(".github/workflows/ci.yml")] }, tasks: [approved("foo", "a"), approved("bar", "b")] });
  assert.deepEqual(await actions(f), ["would merge", "would ask", "would withdraw"]);
  assert.equal(f.updates.length, 0);
  assert.equal(f.calls.some((call) => call[0] === "gh" && ["merge", "ready"].includes(call[2])), false);
  const off = fakes({ policy: POLICY.replace(/"mode": "\w+"/, '"mode": "disabled"'), prs: [pr(7, "a")], tasks: [approved("foo", "a")] });
  assert.deepEqual(await actions(off), []);
  assert.equal(off.calls.some((call) => call[0] === "gh"), false);
});

test("a PR that changes an existing test asks the operator on its task, and merges only after Merge on that head", async () => {
  const files = { 8: [modified("lib/foo.ts"), modified("test/foo.test.mjs")] };
  const first = fakes({ prs: [pr(8, "b")], files, tasks: [approved("foo", "b")] });
  assert.deepEqual(await actions(first), ["asked"]);
  assert.deepEqual(first.updates[0][1].ask.options, ["Merge", "Hold"]);
  assert.match(first.updates[0][1].ask.text, /existing tests/);
  const question = { text: first.updates[0][1].ask.text, answer: { text: "Merge" } };
  assert.deepEqual(await actions(fakes({ prs: [pr(8, "b")], files, tasks: [approved("foo", "b", { question })] })), ["merged"]);
  assert.deepEqual(await actions(fakes({ prs: [pr(8, "b")], files, tasks: [approved("foo", "b", { question: { ...question, answer: { text: "Hold" } } })] })), ["held"]);
});

test("a push re-checks the PR: a ready PR without approval for its new head goes back to draft, and an old Merge answer does not carry over", async () => {
  const withdrawn = fakes({ prs: [pr(8, "c", { isDraft: false })], tasks: [approved("foo", "b")] });
  assert.deepEqual(await actions(withdrawn), ["withdrawn"]);
  assert.ok(ran(withdrawn, "gh pr ready 8 --undo"));
  const question = { text: `Merge #8 (${sha("b").slice(0, 12)})? It touches CI or workflows.`, answer: { text: "Merge" } };
  const f = fakes({ prs: [pr(8, "c")], files: { 8: [modified(".github/workflows/ci.yml")] }, tasks: [approved("foo", "c", { question })] });
  assert.deepEqual(await actions(f), ["asked"]);
});

test("an open finding at or above blockSeverity blocks; only its author clears it, the engineer cannot", async () => {
  const progress = [
    { by: "run:feat#reviewer", text: "finding high r1: the retry loop never ends" },
    { by: "run:feat#reviewer", text: "finding low r2: rename x" },
    { by: "run:feat#engineer", text: "resolved r1" },
  ];
  const blocked = fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a", { progress })] });
  const out = await mergeSweep({ cwd: "/repo", tasks: blocked.tasks, runOf: blocked.runOf, run: blocked.run });
  assert.deepEqual(out.map((item) => [item.action, item.detail]), [["blocked", "open findings: high r1"]]);
  const cleared = [...progress, { by: "run:feat#reviewer", text: "resolved r1" }];
  assert.deepEqual(await actions(fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a", { progress: cleared })] })), ["merged"]);
  assert.deepEqual(openFindings({ progress }, "low", new Set(["run:feat#reviewer"])), ["high r1", "low r2"]);
});

test("pending checks wait, non-team branches are ignored, and the policy comes from origin/main", async () => {
  const f = fakes({ prs: [pr(9, "d", { statusCheckRollup: [{ status: "IN_PROGRESS" }] }), { ...pr(10, "e"), headRefName: "feat/x" }], tasks: [approved("foo", "d")] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: f.tasks, runOf: f.runOf, run: f.run })).map((item) => [item.pr, item.action]), [[9, "waiting"]]);
  assert.ok(ran(f, "git show origin/main:.temmo/factory/merge-policy.json"));
});

test("the shipped policy guards itself, the runner, the bus, oncebitten, CI, goldens, sandbox code, renames from guarded paths and big diffs", () => {
  const policy = parsePolicy(POLICY);
  for (const file of [".temmo/factory/merge-policy.json", ".ai-collab/factory/merge-policy.json", "runner/runner.ts", "lib/bus.ts", ".oncebitten/rules/x.yaml", ".github/workflows/ci.yml", "test/golden/surfaces/cli.json", "lib/sandbox.ts", "lib/approvals.ts", "lib/config.ts"]) {
    assert.notDeepEqual(needsOperator(policy, [modified(file)]), [], file);
  }
  assert.deepEqual(needsOperator(policy, [modified("lib/foo.ts"), modified("docs/x.md"), added("test/new.test.mjs")]), []);
  assert.deepEqual(needsOperator(policy, [{ filename: "lib/moved.ts", previous_filename: "runner/old.ts", status: "renamed", additions: 0, deletions: 0 }]), ["the runner"]);
  assert.deepEqual(needsOperator(policy, [{ filename: "test/renamed.test.mjs", previous_filename: "test/old.test.mjs", status: "renamed", additions: 0, deletions: 0 }]), ["existing tests"]);
  assert.deepEqual(needsOperator(policy, [modified("lib/foo.ts", 801)]), ["801 lines (cap 800)"]);
  assert.deepEqual(needsOperator(policy, Array.from({ length: 26 }, (_, i) => modified(`lib/f${i}.ts`, 1))), ["26 files (cap 25)"]);
  assert.deepEqual(needsOperator({ ...policy, only: ["docs/**"] }, [modified("docs/a.md"), modified("lib/foo.ts")]), ["paths outside the only list"]);
  assert.throws(() => parsePolicy('{"mode":"yolo"}'), /disabled, shadow, live/);
});

test("the factory tick is off until defaults.json says factory: true, then sweeps and starts the factory", async (t) => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { factoryTick } = await import("../lib/factory-tick.ts");
  const home = mkdtempSync(join(tmpdir(), "factory-tick-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, TEMMO_STATE_DIR: join(home, "state") };
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const runner = { startPattern: async (input) => ({ status: 201, body: { id: "fac0001", status: "running", input } }), get: async () => ({ status: 404 }), close: async () => ({ status: 404 }) };
  const f = fakes({ prs: [pr(7, "a")], files: { 7: [modified("lib/foo.ts")] }, tasks: [approved("foo", "a")] });
  assert.deepEqual(await factoryTick({ cfg, root: "/repo", runner, env, run: f.run, tasks: f.tasks }), ['skipped: factory is off; set "factory": true in defaults.json to run it']);
  assert.equal(f.calls.length, 0);
  const root = mkdtempSync(join(tmpdir(), "factory-root-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(home, ".config", "temmo"), { recursive: true });
  mkdirSync(join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo"), { recursive: true });
  writeFileSync(join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo", "featrun7.json"), JSON.stringify(feature("featrun7")));
  writeFileSync(join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ factory: true }));
  assert.match((await factoryTick({ cfg, root, runner, env, run: f.run, tasks: f.tasks }))[0], /^skipped: no mission file MISSION.md/);
  mkdirSync(join(root, ".temmo", "factory"), { recursive: true });
  writeFileSync(join(root, ".temmo", "factory", "factory.json"), JSON.stringify({ mission: "docs/VISION.md" }));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "VISION.md"), "# Vision\n");
  let started;
  const seen = { ...runner, startPattern: async (input) => { started = input; return runner.startPattern(input); } };
  assert.deepEqual(await factoryTick({ cfg, root, runner: seen, env, run: f.run, tasks: f.tasks }), ["sweep: #7 merged (foo): low risk", "started: run fac0001"]);
  assert.match(started.task, /Mission file: docs\/VISION.md\.$/);
  writeFileSync(join(root, ".temmo", "factory", "factory.json"), JSON.stringify({ mission: "../etc/passwd" }));
  await assert.rejects(factoryTick({ cfg, root, runner, env, run: f.run, tasks: f.tasks }), /repo-relative/);
});
