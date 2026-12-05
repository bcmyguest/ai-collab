import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mergeSweep, reviewersOf } from "../lib/merge-sweep.ts";

const live = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8").replace('"mode": "shadow"', '"mode": "live"');
const head = "a".repeat(40);
const ENGINEER = "claude#e1";
const REVIEWER = "claude#r1";
const feature = { id: "feat0001", instances: { engineer: [ENGINEER], reviewer: [REVIEWER], senior: ["claude#s1"] } };
const pr = { number: 7, headRefName: "team/feat0001", headRefOid: head, isDraft: true, statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] };

async function sweep(progress, runOf = (id) => (id === feature.id ? feature : undefined)) {
  const run = async (file, argv) => {
    if (file === "git" && argv[0] === "show") return { status: 0, stdout: live, stderr: "" };
    if (file === "gh" && argv[1] === "list") return { status: 0, stdout: JSON.stringify([pr]), stderr: "" };
    if (file === "gh" && argv[0] === "api") return { status: 0, stdout: JSON.stringify({ filename: "lib/foo.ts", status: "modified", additions: 5, deletions: 0 }), stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  const tasks = { list: () => [{ id: "foo", progress }], update: async () => ({}) };
  return (await mergeSweep({ cwd: "/repo", tasks, runOf, run })).map((item) => `${item.action}: ${item.detail}`);
}

test("an approval the engineer or senior writes is ignored; the run's reviewer's approval is honoured", async () => {
  assert.deepEqual(await sweep([{ by: ENGINEER, text: `approved ${head}` }, { by: "claude#s1", text: `approved ${head}` }]), ["skipped: no approval for this head"]);
  assert.deepEqual(await sweep([{ by: REVIEWER, text: `approved ${head}` }]), ["merged: low risk"]);
});

test("a PR whose run file is missing has no trusted reviewer, so nothing approves it", async () => {
  assert.deepEqual(await sweep([{ by: REVIEWER, text: `approved ${head}` }], () => undefined), ["skipped: no approval for this head"]);
});

test("the engineer cannot overwrite a reviewer's finding with its own and then resolve it", async () => {
  const progress = [
    { by: REVIEWER, text: "finding high r1: the retry loop never ends" },
    { by: ENGINEER, text: "finding low r1: nothing to see" },
    { by: ENGINEER, text: "resolved r1" },
    { by: REVIEWER, text: `approved ${head}` },
  ];
  assert.deepEqual(await sweep(progress), ["blocked: open findings: high r1"]);
  assert.deepEqual(await sweep([...progress, { by: REVIEWER, text: "resolved r1" }]), ["merged: low risk"]);
});

test("a reviewer a failover replaced still counts as the run's reviewer", () => {
  const run = { instances: { reviewer: ["claude#r2"] }, failovers: [{ role: "reviewer", index: 0, replaced: REVIEWER }, { role: "engineer", index: 0, replaced: ENGINEER }] };
  assert.deepEqual([...reviewersOf(run)].sort(), [REVIEWER, "claude#r2"]);
});
