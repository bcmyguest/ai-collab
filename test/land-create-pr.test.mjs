// A ready PR from a thread's branch: requestLand writes the proof into the body and `land request --proof` passes it on.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { requestLand } from "../lib/land.ts";
import { land } from "../lib/land-cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const PROOF = "$ npm test\nℹ pass 12\n";
const PR_URL = "https://github.com/o/r/pull/21";

// Answers git and gh for a branch with two commits ahead of origin/main; every call is recorded.
function fakeRun({ open = "[]" } = {}) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push({ file, argv });
    if (file === "gh" && argv[1] === "list") return ok(open);
    if (file === "gh" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (argv[0] === "log" && argv.includes("-1")) return ok("Add the widget\n");
    if (argv[0] === "log") return ok("Add the widget\nFix the widget\n");
    return ok();
  };
  run.calls = calls;
  return run;
}

const createCall = (run) => run.calls.find((c) => c.file === "gh" && c.argv[1] === "create");

test("requestLand with proof opens a ready PR whose body has the commits and the proof", async () => {
  const run = fakeRun();
  const result = await requestLand("feat/widget", { run, cwd: "/work", proof: PROOF });
  assert.deepEqual(result, { url: PR_URL, created: true });
  const argv = createCall(run).argv;
  assert.equal(argv.includes("--draft"), false, "the PR is ready for review");
  assert.equal(argv.includes("--fill"), false, "the title and body are not taken from the commits alone");
  assert.equal(argv[argv.indexOf("--title") + 1], "Add the widget");
  const body = argv[argv.indexOf("--body") + 1];
  assert.match(body, /## Commits\n- Add the widget\n- Fix the widget/);
  assert.ok(body.includes(PROOF.trim()), "the proof is in the body");
});

test("requestLand without proof keeps --fill and a ready PR", async () => {
  const run = fakeRun();
  await requestLand("feat/widget", { run, cwd: "/work" });
  assert.deepEqual(createCall(run).argv, ["pr", "create", "--base", "main", "--head", "feat/widget", "--fill"]);
});

test("requestLand with proof reuses the open PR and creates nothing", async () => {
  const run = fakeRun({ open: JSON.stringify([{ url: "https://github.com/o/r/pull/3" }]) });
  assert.deepEqual(await requestLand("feat/widget", { run, cwd: "/work", proof: PROOF }), { url: "https://github.com/o/r/pull/3", created: false });
  assert.equal(createCall(run), undefined);
});

test("requestLand with proof still refuses main", async () => {
  const run = fakeRun();
  await assert.rejects(requestLand("main", { run, cwd: "/work", proof: PROOF }), /main/);
  assert.equal(run.calls.length, 0);
});

test("requestLand with title and description uses the author's text and skips the commit list", async () => {
  const run = fakeRun();
  await requestLand("feat/widget", { run, cwd: "/work", title: "Widget, finished", description: "## What\nShips the widget.\n" });
  const argv = createCall(run).argv;
  assert.equal(argv[argv.indexOf("--title") + 1], "Widget, finished");
  const body = argv[argv.indexOf("--body") + 1];
  assert.equal(body, "## What\nShips the widget.");
  assert.equal(body.includes("## Proof"), false, "no proof section when proof was not given");
});

test("requestLand with description and proof appends the proof section", async () => {
  const run = fakeRun();
  await requestLand("feat/widget", { run, cwd: "/work", proof: PROOF, description: "Why: the operator asked." });
  const argv = createCall(run).argv;
  assert.match(argv[argv.indexOf("--body") + 1], /^Why: the operator asked\.\n\n## Proof/);
});

test("land request --proof reads the file and passes it to the PR body", async (t) => {
  const dir = tempDir(t, "land-proof-");
  const file = join(dir, "proof.txt");
  writeFileSync(file, PROOF);
  const run = fakeRun();
  let output = "";
  const status = await land(["request", "feat/widget", "--proof", file], { env: {}, out: { write: (m) => { output += m; } }, err: { write: () => {} }, run, cwd: "/work" });
  assert.equal(status, 0);
  assert.equal(output, `${PR_URL}\n`);
  const argv = createCall(run).argv;
  assert.ok(argv[argv.indexOf("--body") + 1].includes(PROOF.trim()));
});

test("land request rejects a --proof with no file and any other argument", async () => {
  const run = fakeRun();
  const err = { write: () => {} };
  for (const rest of [["--proof"], ["--proof", ""], ["--draft"], ["--proof", "a", "extra"]]) {
    assert.equal(await land(["request", "feat/widget", ...rest], { env: {}, out: { write: () => {} }, err, run, cwd: "/work" }), 1, JSON.stringify(rest));
  }
  assert.equal(run.calls.length, 0);
});
