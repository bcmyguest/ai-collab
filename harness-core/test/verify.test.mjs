import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBlock, fitTail, recordBlock, renderBlock, readBlock, verifyCommand } from "../verify.mjs";

const SHA = "a".repeat(40);
const HEAD = "b".repeat(40);
const TAIL = ["first", "second", "third"].join("\n");

function capture() {
  const out = { stdout: "", stderr: "" };
  return {
    out,
    io: { stdout: (s) => { out.stdout += s; }, stderr: (s) => { out.stderr += s; } },
  };
}

const prek = (status, stdout = "ok\n") => () => ({ status, stdout, stderr: "" });

test("renderBlock writes the markers, command line and fenced tail exactly", () => {
  assert.equal(
    renderBlock({ sha: SHA, exit: 0, tail: TAIL }),
    [
      `<!-- harness:verify sha=${SHA} exit=0 -->`,
      "`prek run --stage manual --all-files`",
      "```text",
      TAIL,
      "```",
      "<!-- /harness:verify -->",
    ].join("\n"),
  );
});

test("renderBlock lengthens the fence past a backtick run in the output", () => {
  const block = renderBlock({ sha: SHA, exit: 1, tail: "x\n```\ny" });
  assert.ok(block.includes("````text\nx\n```\ny\n````"));
});

test("recordBlock appends the block to a body without one", () => {
  const { body, tail } = recordBlock({ body: "## Why\n\nFix it.", sha: SHA, exit: 0, output: "ok\n" });
  assert.equal(tail, "ok");
  assert.ok(body.startsWith("## Why\n\nFix it.\n\n<!-- harness:verify "));
  assert.equal(readBlock(body).sha, SHA);
});

test("recordBlock replaces an existing block and keeps one marker pair", () => {
  const first = recordBlock({ body: "Intro", sha: SHA, exit: 1, output: "old" }).body;
  const second = recordBlock({ body: first, sha: HEAD, exit: 0, output: "new" }).body;
  assert.equal(second.match(/<!-- harness:verify /g).length, 1);
  assert.deepEqual(readBlock(second), { sha: HEAD, exit: 0, command: "prek run --stage manual --all-files" });
  assert.ok(second.startsWith("Intro\n\n"));
});

test("recordBlock keeps dollar sequences in the output literal", () => {
  const first = recordBlock({ body: "", sha: SHA, exit: 0, output: "cost $& and $1" }).body;
  const second = recordBlock({ body: first, sha: HEAD, exit: 0, output: "cost $& and $1" }).body;
  assert.ok(second.includes("cost $& and $1"));
});

test("recordBlock keeps the last 40 output lines", () => {
  const output = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
  const { tail } = recordBlock({ body: "", sha: SHA, exit: 0, output });
  assert.equal(tail.split("\n").length, 40);
  assert.ok(tail.startsWith("line 61\n") && tail.endsWith("line 100"));
});

test("recordBlock trims the tail so the body fits the 4000-character cap", () => {
  const output = Array.from({ length: 40 }, (_, i) => `${i + 1} ${"x".repeat(300)}`).join("\n");
  const { body, tail } = recordBlock({ body: "## Testing", sha: SHA, exit: 0, output, limit: 4000 });
  assert.ok(body.length <= 4000, `body is ${body.length} characters`);
  assert.ok(tail.endsWith(`40 ${"x".repeat(300)}`), "the newest line is kept");
  assert.ok(!tail.startsWith("1 "), "the oldest lines go first");
});

test("recordBlock cuts a single over-long line when no whole line fits", () => {
  const { body } = recordBlock({ body: "", sha: SHA, exit: 0, output: "y".repeat(5000), limit: 4000 });
  assert.ok(body.length <= 4000);
  assert.ok(readBlock(body));
});

test("fitTail returns nothing for a zero budget", () => {
  assert.equal(fitTail(["a", "b"], 0), "");
});

test("checkBlock passes when the sha matches the head and exit is 0", () => {
  const body = recordBlock({ body: "", sha: HEAD, exit: 0, output: "ok" }).body;
  const verdict = checkBlock({ body, head: HEAD });
  assert.deepEqual([verdict.code, verdict.result], [0, "pass"]);
});

test("checkBlock fails when the sha differs from the head", () => {
  const body = recordBlock({ body: "", sha: SHA, exit: 0, output: "ok" }).body;
  const verdict = checkBlock({ body, head: HEAD });
  assert.equal(verdict.code, 1);
  assert.equal(verdict.reason, `verify block sha ${SHA.slice(0, 7)} differs from head ${HEAD.slice(0, 7)}`);
});

test("checkBlock fails when the block is missing", () => {
  const verdict = checkBlock({ body: "No block here", head: HEAD });
  assert.deepEqual([verdict.code, verdict.reason], [1, "verify block missing from the PR body"]);
});

test("checkBlock fails on the untouched PR template placeholder", () => {
  const placeholder = "<!-- harness:verify sha=<40-hex HEAD sha> exit=<exit code> -->\n`x`\n```text\n<output tail>\n```\n<!-- /harness:verify -->";
  assert.equal(checkBlock({ body: placeholder, head: HEAD }).code, 1);
});

test("checkBlock fails on a non-zero exit with the same sha", () => {
  const body = recordBlock({ body: "", sha: HEAD, exit: 3, output: "boom" }).body;
  const verdict = checkBlock({ body, head: HEAD });
  assert.deepEqual([verdict.code, verdict.reason], [1, "verify exit 3"]);
});

test("verify records on the PR, prints the block and exits with the prek code", async () => {
  const writes = [];
  const forge = {
    bodyLimit: 4000,
    find: async () => ({ number: 7, body: "Why text", head: HEAD }),
    write: async (w) => { writes.push(w); },
  };
  const { io, out } = capture();
  const code = await verifyCommand([], { cwd: "/repo", env: {}, run: (cmd, args) => (cmd === "git" ? { status: 0, stdout: `${HEAD}\n` } : prek(2)()), forge, ...io });
  assert.equal(code, 2);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].number, 7);
  assert.equal(readBlock(writes[0].body).sha, HEAD);
  assert.equal(readBlock(writes[0].body).exit, 2);
  assert.ok(out.stdout.includes("recorded on PR #7"));
});

test("verify without a PR prints the block, writes nothing and exits with the prek code", async () => {
  let wrote = false;
  const forge = { bodyLimit: 4000, find: async () => null, write: async () => { wrote = true; } };
  const { io, out } = capture();
  const code = await verifyCommand([], { cwd: "/repo", env: {}, run: (cmd) => (cmd === "git" ? { status: 0, stdout: `${HEAD}\n` } : prek(0)()), forge, ...io });
  assert.equal(code, 0);
  assert.equal(wrote, false);
  assert.ok(out.stdout.startsWith("<!-- harness:verify sha="));
  assert.ok(out.stdout.includes("no open PR for this branch"));
});

test("verify --json prints sha, exit, command and pr only", async () => {
  const forge = { bodyLimit: 4000, find: async () => ({ number: 9, body: "", head: HEAD }), write: async () => {} };
  const { io, out } = capture();
  const code = await verifyCommand(["--json"], { cwd: "/repo", env: {}, run: (cmd) => (cmd === "git" ? { status: 0, stdout: `${HEAD}\n` } : prek(0)()), forge, ...io });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out.stdout), { sha: HEAD, exit: 0, command: "prek run --stage manual --all-files", pr: 9 });
});

test("verify exits 2 and says so when the forge write fails", async () => {
  const forge = {
    bodyLimit: 4000,
    find: async () => ({ number: 3, body: "", head: HEAD }),
    write: async () => { throw new Error("gh pr edit failed: no auth"); },
  };
  const { io, out } = capture();
  const code = await verifyCommand([], { cwd: "/repo", env: {}, run: (cmd) => (cmd === "git" ? { status: 0, stdout: `${HEAD}\n` } : prek(0)()), forge, ...io });
  assert.equal(code, 2);
  assert.ok(out.stderr.includes("gh pr edit failed"));
});

test("check passes for a matching block and prints one line", async () => {
  const body = recordBlock({ body: "", sha: HEAD, exit: 0, output: "ok" }).body;
  const forge = { find: async () => ({ number: 4, body, head: HEAD }) };
  const { io, out } = capture();
  const code = await verifyCommand(["--check", "--pr", "4"], { cwd: "/repo", env: {}, run: () => ({ status: 0, stdout: "" }), forge, ...io });
  assert.equal(code, 0);
  assert.equal(out.stdout, `pass: verified sha ${HEAD.slice(0, 7)} exit 0\n`);
});

test("check fails with exit 1 on a mismatch, a missing block and a non-zero exit", async () => {
  const cases = [
    [recordBlock({ body: "", sha: "c".repeat(40), exit: 0, output: "" }).body, "differs"],
    ["no block", "missing"],
    [recordBlock({ body: "", sha: HEAD, exit: 1, output: "" }).body, "exit 1"],
  ];
  for (const [body, word] of cases) {
    const forge = { find: async () => ({ number: 4, body, head: HEAD }) };
    const { io, out } = capture();
    const code = await verifyCommand(["--check"], { cwd: "/repo", env: {}, run: () => ({ status: 0, stdout: "" }), forge, ...io });
    assert.equal(code, 1, word);
    assert.ok(out.stdout.startsWith("fail: ") && out.stdout.includes(word), out.stdout);
  }
});

test("check exits 2 when no PR is found or the forge fails", async () => {
  const noPr = { find: async () => null };
  const { io: io1, out: out1 } = capture();
  assert.equal(await verifyCommand(["--check"], { cwd: "/repo", env: {}, run: () => ({ status: 0, stdout: "" }), forge: noPr, ...io1 }), 2);
  assert.ok(out1.stderr.includes("no open PR"));
  const broken = { find: async () => { throw new Error("Azure DevOps GET returned HTTP 401"); } };
  const { io: io2, out: out2 } = capture();
  assert.equal(await verifyCommand(["--check", "--json"], { cwd: "/repo", env: {}, run: () => ({ status: 0, stdout: "" }), forge: broken, ...io2 }), 2);
  assert.ok(out2.stderr.includes("HTTP 401"));
});

test("check --json prints the verdict", async () => {
  const body = recordBlock({ body: "", sha: HEAD, exit: 0, output: "ok" }).body;
  const forge = { find: async () => ({ number: 4, body, head: HEAD }) };
  const { io, out } = capture();
  await verifyCommand(["--check", "--json"], { cwd: "/repo", env: {}, run: () => ({ status: 0, stdout: "" }), forge, ...io });
  assert.deepEqual(JSON.parse(out.stdout), {
    code: 0, result: "pass", reason: `verified sha ${HEAD.slice(0, 7)} exit 0`,
    sha: HEAD, exit: 0, command: "prek run --stage manual --all-files", head: HEAD, pr: 4,
  });
});

test("unknown flags and a bad --pr exit 2", async () => {
  const { io, out } = capture();
  assert.equal(await verifyCommand(["--bogus"], { cwd: "/repo", env: {}, run: () => ({ status: 0, stdout: "" }), forge: null, ...io }), 2);
  assert.equal(await verifyCommand(["--pr", "x"], { cwd: "/repo", env: {}, run: () => ({ status: 0, stdout: "" }), forge: null, ...io }), 2);
  assert.ok(out.stderr.includes("unknown argument --bogus"));
});
