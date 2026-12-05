// The merge sweep's cleanup: closing duplicate and already-landed team/* PRs, and bouncing tasks whose PR checks failed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeSweep, prTask } from "../lib/merge-sweep.ts";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
const policyIn = (mode) => POLICY.replace(/"mode": "\w+"/, `"mode": "${mode}"`);
const sha = (c) => c.repeat(40);
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
const red = [
  { name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/o/r/actions/runs/1/job/55" },
  { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
];
const LOG = [
  "test\tRun tests\t2026-12-05T00:00:00Z ✖ the sweep closes duplicates (3.2ms)",
  "test\tRun tests\t2026-12-05T00:00:00Z ✖ failing tests:",
  "test\tRun tests\t2026-12-05T00:00:00Z ✖ the sweep closes duplicates (3.2ms)",
  "test\tRun tests\t2026-12-05T00:00:00Z ✖ bounce once per head",
].join("\n");

// Each team/<run> branch is its own run: run:<id>#reviewer reviews it, claude#e<id> builds it.
const runOf = (id) => ({ id, instances: { engineer: [`claude#${id}`, "run:child"], reviewer: [`run:${id}#reviewer`] } });
const pr = (n, c, extra = {}) => ({ number: n, headRefName: `team/run${n}xx`, headRefOid: sha(c), isDraft: true, statusCheckRollup: green, ...extra });
const by = (n) => `run:run${n}xx#reviewer`;

/** A fake host: gh and git answer from the tables given; tasks is a mutable store; sent records notices. */
function fakes({ prs, mode = "live", tasks: list, cherry = {}, patch = {}, mainPatches = "", logs = LOG }) {
  const calls = [];
  const sent = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "git" && argv[0] === "show") return ok(policyIn(mode));
    if (file === "git" && argv[0] === "cherry") return ok(cherry[argv[2]] ?? "");
    // No PR here is stacked on another, so nothing restacks.
    if (file === "git" && argv[0] === "merge-base" && argv[1] === "--is-ancestor") return { status: 1, stdout: "", stderr: "" };
    if (file === "git" && argv[0] === "merge-base" && argv[1] === "origin/main") return ok(patch[argv[2]] ? sha("0") : "");
    if (file === "sh" && argv[1].startsWith("git diff")) return ok(patch[argv[4]] ? `${patch[argv[4]]} ${sha("0")}` : "");
    if (file === "sh" && argv[1].startsWith("git log")) return ok(mainPatches);
    if (file === "gh" && argv[1] === "list") return ok(JSON.stringify(prs));
    if (file === "gh" && argv[0] === "api") return ok(JSON.stringify({ filename: "lib/foo.ts", status: "modified", additions: 5, deletions: 0 }));
    if (file === "gh" && argv[0] === "run") return ok(logs);
    return ok();
  };
  const tasks = {
    list: () => list,
    update: async (id, patch) => {
      const task = list.find((item) => item.id === id);
      if (patch.status) task.status = patch.status;
      if (patch.progress) (task.progress ??= []).push(patch.progress);
      return task;
    },
  };
  const notify = async (address, text) => { sent.push([address, text]); };
  const sweep = async () => (await mergeSweep({ cwd: "/repo", tasks, runOf, run, notify })).map((item) => [item.pr, item.action, item.detail]);
  return { calls, sent, sweep, tasks: list, writes: () => calls.filter((call) => call[0] === "gh" && ["close", "merge", "ready"].includes(call[2])) };
}

test("merging a task's PR closes its other team/* PRs as superseded, found by an older approval or by owner, and leaves other tasks' PRs", async () => {
  const tasks = [
    { id: "foo", status: "review", progress: [{ by: by(7), text: `approved ${sha("a")}` }, { by: by(8), text: `approved ${sha("c")}` }] },
    { id: "bar", status: "building", owner: "claude#run10xx", progress: [] },
    { id: "foo2", status: "building", owner: "claude#run9xx", progress: [] },
  ];
  // #8's head b moved past its approval at c; #9's run owns foo2; #10's run owns bar.
  const f = fakes({ prs: [pr(7, "a"), pr(8, "b"), pr(9, "d"), pr(10, "e")], tasks });
  assert.deepEqual(await f.sweep(), [
    [7, "merged", "low risk"],
    [8, "closed", "superseded by #7"],
    [9, "skipped", "no approval for this head"],
    [10, "skipped", "no approval for this head"],
  ]);
  assert.deepEqual(f.writes().filter((call) => call[2] === "close"), [["gh", "pr", "close", "8", "--comment", "Superseded by #7"]]);
  assert.equal(prTask(tasks, pr(9, "d"), runOf("run9xx"), "merge-sweep")?.id, "foo2");
  assert.equal(prTask(tasks, pr(11, "f"), runOf("run11xx"), "merge-sweep"), undefined);
  assert.equal(prTask(tasks, pr(11, "f"), { ...runOf("run11xx"), taskId: "bar" }, "merge-sweep")?.id, "bar");
});

test("an open team/* PR whose diff is already on main closes: every commit upstream, or the whole diff's patch-id on a main commit", async () => {
  const f = fakes({
    prs: [pr(7, "a"), pr(8, "b"), pr(9, "c")],
    tasks: [],
    cherry: { [sha("a")]: `- ${sha("1")}\n- ${sha("2")}\n`, [sha("b")]: `+ ${sha("3")}\n`, [sha("c")]: `+ ${sha("4")}\n` },
    patch: { [sha("b")]: "p1", [sha("c")]: "p9" },
    mainPatches: `p0 ${sha("5")}\np1 ${sha("6")}\n`,
  });
  assert.deepEqual((await f.sweep()).filter(([, action]) => action === "closed"), [
    [7, "closed", "already on main: every commit is already on main"],
    [8, "closed", `already on main: its patch-id matches ${sha("6").slice(0, 12)} on main`],
  ]);
  assert.deepEqual(f.writes().map((call) => call.slice(0, 4)), [["gh", "pr", "close", "7"], ["gh", "pr", "close", "8"]]);
  assert.ok(f.calls.some((call) => call.join(" ") === `git fetch --quiet origin team/run8xx`));
});

test("failing checks bounce the task to building once per head, with the PR, head, checks and tests, and tell the engineer", async () => {
  const tasks = [{ id: "foo", status: "review", progress: [{ by: by(7), text: `approved ${sha("a")}` }] }];
  const f = fakes({ prs: [pr(7, "a", { statusCheckRollup: red })], tasks });
  const first = await f.sweep();
  assert.deepEqual(first.map(([n, action]) => [n, action]), [[7, "bounced"], [7, "waiting"]]);
  assert.equal(tasks[0].status, "building");
  const note = tasks[0].progress.at(-1);
  assert.equal(note.by, "merge-sweep");
  assert.equal(note.text, `bounced #7 at ${sha("a")}: failing checks: test; failing tests: the sweep closes duplicates; bounce once per head`);
  assert.ok(f.calls.some((call) => call.join(" ") === "gh run view --job 55 --log-failed"));
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], "claude#run7xx");
  assert.match(f.sent[0][1], new RegExp(`PR #7 \\(team/run7xx\\) at ${sha("a")}; task foo is back to building`));
  assert.match(f.sent[0][1], /failing tests: the sweep closes duplicates/);

  // The next tick on the same head does nothing new, even after the engineer moved the task on.
  tasks[0].status = "review";
  assert.deepEqual((await f.sweep()).map(([n, action]) => [n, action]), [[7, "waiting"]]);
  assert.equal(tasks[0].status, "review");
  assert.equal(f.sent.length, 1);

  // A new red head bounces again; a task in building stays there and still gets the note.
  const g = fakes({ prs: [pr(7, "b", { statusCheckRollup: red })], tasks: [{ ...tasks[0], status: "building", progress: [...tasks[0].progress] }] });
  assert.deepEqual((await g.sweep()).map(([, action]) => action), ["bounced", "skipped"]);
  assert.match(g.tasks[0].progress.at(-1).text, new RegExp(`^bounced #7 at ${sha("b")}`));
  assert.equal(g.sent.length, 1);
});

test("a red PR whose task is done, or whose task cannot be found, does not bounce", async () => {
  const done = fakes({ prs: [pr(7, "a", { statusCheckRollup: red })], tasks: [{ id: "foo", status: "done", progress: [{ by: by(7), text: `approved ${sha("a")}` }] }] });
  assert.deepEqual((await done.sweep()).map(([, action]) => action), ["waiting"]);
  const unknown = fakes({ prs: [pr(7, "a", { statusCheckRollup: red })], tasks: [] });
  assert.deepEqual((await unknown.sweep()).map(([, action]) => action), ["skipped"]);
  assert.equal(done.sent.length + unknown.sent.length, 0);
});

test("shadow mode logs would close and would bounce next to would merge, and writes, closes and sends nothing", async () => {
  const tasks = [
    { id: "foo", status: "review", progress: [{ by: by(7), text: `approved ${sha("a")}` }, { by: by(8), text: `approved ${sha("c")}` }] },
    { id: "bar", status: "review", progress: [{ by: by(9), text: `approved ${sha("d")}` }] },
  ];
  const f = fakes({
    mode: "shadow",
    prs: [pr(7, "a"), pr(8, "b"), pr(9, "d", { statusCheckRollup: red }), pr(10, "e")],
    tasks,
    cherry: { [sha("e")]: `- ${sha("1")}\n` },
  });
  assert.deepEqual(await f.sweep(), [
    [7, "would merge", "low risk"],
    [8, "would close", "superseded by #7"],
    [9, "would bounce", "failing checks: test"],
    [9, "waiting", "checks failure"],
    [10, "would close", "already on main: every commit is already on main"],
  ]);
  assert.deepEqual(f.writes(), []);
  assert.deepEqual(f.sent, []);
  assert.equal(tasks[1].status, "review");
  assert.equal(tasks.flatMap((task) => task.progress).length, 3);
});
