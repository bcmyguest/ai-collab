import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeSweep, parsePolicy, classify } from "../lib/merge-sweep.ts";

const POLICY = readFileSync(new URL("../.ai-collab/factory/merge-policy.json", import.meta.url), "utf8");
const live = POLICY.replace('"mode": "shadow"', '"mode": "live"');
const sha = (c) => c.repeat(40);
const green = [{ status: "COMPLETED", conclusion: "SUCCESS" }];

function fakes({ prs, policy = live, onMain = [], tasks: list }) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    if (file === "git" && argv[0] === "show") return { status: 0, stdout: policy, stderr: "" };
    if (file === "git" && argv[0] === "cat-file") return { status: onMain.includes(argv[2].replace("origin/main:", "")) ? 0 : 1, stdout: "", stderr: "" };
    if (file === "gh" && argv[1] === "list") return { status: 0, stdout: JSON.stringify(prs), stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  const updates = [];
  const tasks = { list: () => list, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
  return { run, tasks, calls, updates };
}
const pr = (n, c, files, extra = {}) => ({ number: n, headRefName: `team/run${n}`, headRefOid: sha(c), isDraft: true, files: files.map((path) => ({ path })), statusCheckRollup: green, ...extra });
const approved = (id, c, extra = {}) => ({ id, progress: [{ text: `approved ${sha(c)}` }], ...extra });

test("an approved low-risk PR on a green head merges by rebase on that head, and its task moves to done", async () => {
  const f = fakes({ prs: [pr(7, "a", ["lib/foo.ts", "test/foo-new.test.mjs"])], tasks: [approved("foo", "a")] });
  const out = await mergeSweep({ cwd: "/repo", tasks: f.tasks, run: f.run });
  assert.deepEqual(out.map((item) => item.action), ["merged"]);
  assert.ok(f.calls.some((call) => call.join(" ") === `gh pr ready 7`));
  assert.ok(f.calls.some((call) => call.join(" ") === `gh pr merge 7 --rebase --match-head-commit ${sha("a")}`));
  assert.equal(f.updates[0][1].status, "done");
});

test("shadow mode, the shipped default, logs would merge or would ask and writes nothing", async () => {
  const f = fakes({ policy: POLICY, prs: [pr(7, "a", ["lib/foo.ts"])], tasks: [approved("foo", "a")] });
  const out = await mergeSweep({ cwd: "/repo", tasks: f.tasks, run: f.run });
  assert.deepEqual(out.map((item) => item.action), ["would merge"]);
  assert.equal(f.calls.some((call) => call[1] === "pr" && call[2] === "merge"), false);
  const risky = fakes({ policy: POLICY, prs: [pr(8, "b", [".github/workflows/ci.yml"])], tasks: [approved("foo", "b")] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: risky.tasks, run: risky.run })).map((item) => item.action), ["would ask"]);
  assert.equal(risky.updates.length, 0);
});

test("a PR that changes an existing test asks the operator on its task, and merges after the Merge answer", async () => {
  const files = ["lib/foo.ts", "test/foo.test.mjs"];
  const first = fakes({ prs: [pr(8, "b", files)], onMain: ["test/foo.test.mjs"], tasks: [approved("foo", "b")] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: first.tasks, run: first.run })).map((item) => item.action), ["asked"]);
  assert.deepEqual(first.updates[0][1].ask.options, ["Merge", "Hold"]);
  assert.match(first.updates[0][1].ask.text, /existing tests/);
  const question = { text: first.updates[0][1].ask.text, answer: { text: "Merge" } };
  const second = fakes({ prs: [pr(8, "b", files)], onMain: ["test/foo.test.mjs"], tasks: [approved("foo", "b", { question })] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: second.tasks, run: second.run })).map((item) => item.action), ["merged"]);
  const held = fakes({ prs: [pr(8, "b", files)], onMain: ["test/foo.test.mjs"], tasks: [approved("foo", "b", { question: { ...question, answer: { text: "Hold" } } })] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: held.tasks, run: held.run })).map((item) => item.action), ["held"]);
});

test("a push after the operator's answer asks again: approval and answers bind to one head SHA", async () => {
  const question = { text: `Merge #8 (${sha("b").slice(0, 12)})? It touches CI or workflows.`, answer: { text: "Merge" } };
  const f = fakes({ prs: [pr(8, "c", [".github/workflows/ci.yml"])], tasks: [approved("foo", "c", { question })] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: f.tasks, run: f.run })).map((item) => item.action), ["asked"]);
  const stale = fakes({ prs: [pr(8, "c", ["lib/foo.ts"])], tasks: [approved("foo", "b")] });
  assert.deepEqual((await mergeSweep({ cwd: "/repo", tasks: stale.tasks, run: stale.run })).map((item) => item.action), ["skipped"]);
});

test("pending checks wait, non-team branches are ignored, and the policy comes from origin/main", async () => {
  const f = fakes({ prs: [pr(9, "d", ["lib/foo.ts"], { statusCheckRollup: [{ status: "IN_PROGRESS" }] }), { ...pr(10, "e", ["lib/x.ts"]), headRefName: "feat/x" }], tasks: [approved("foo", "d")] });
  const out = await mergeSweep({ cwd: "/repo", tasks: f.tasks, run: f.run });
  assert.deepEqual(out.map((item) => [item.pr, item.action]), [[9, "waiting"]]);
  assert.ok(f.calls.some((call) => call.join(" ") === "git show origin/main:.ai-collab/factory/merge-policy.json"));
});

test("the shipped policy guards itself, the runner, the bus, oncebitten, CI, goldens and sandbox code", () => {
  const policy = parsePolicy(POLICY);
  for (const file of [".ai-collab/factory/merge-policy.json", "runner/runner.ts", "lib/bus.ts", ".oncebitten/rules/x.yaml", ".github/workflows/ci.yml", "test/golden/surfaces/cli.json", "lib/sandbox.ts", "lib/approvals.ts", "lib/config.ts"]) {
    assert.equal(classify(policy, [file], () => false).risky, true, file);
  }
  assert.equal(classify(policy, ["lib/foo.ts", "docs/x.md", "test/new.test.mjs"], () => false).risky, false);
  assert.throws(() => parsePolicy('{"mode":"yolo","guards":[]}'), /shadow or live/);
});

test("the factory tick is off until defaults.json says factory: true, then sweeps and starts the factory", async (t) => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { factoryTick } = await import("../lib/factory-tick.ts");
  const home = mkdtempSync(join(tmpdir(), "factory-tick-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, AI_COLLAB_STATE_DIR: join(home, "state") };
  const cfg = { project: "demo", peer: "operator", stateDir: env.AI_COLLAB_STATE_DIR, peers: [] };
  const runner = { startPattern: async (input) => ({ status: 201, body: { id: "fac0001", status: "running", input } }), get: async () => ({ status: 404 }), close: async () => ({ status: 404 }) };
  const f = fakes({ prs: [pr(7, "a", ["lib/foo.ts"])], tasks: [approved("foo", "a")] });
  assert.deepEqual(await factoryTick({ cfg, root: "/repo", runner, env, run: f.run, tasks: f.tasks }), ['skipped: factory is off; set "factory": true in defaults.json to run it']);
  assert.equal(f.calls.length, 0);
  mkdirSync(join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(join(home, ".config", "ai-collab", "defaults.json"), JSON.stringify({ factory: true }));
  assert.deepEqual(await factoryTick({ cfg, root: "/repo", runner, env, run: f.run, tasks: f.tasks }), ["sweep: #7 merged (foo): low risk", "started: run fac0001"]);
});
