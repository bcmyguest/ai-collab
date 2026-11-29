// Pad freshness check: the block a moved HEAD earns before the pad is injected, and the stamp it is compared
// against (docs/roadmap.md stage 3, piece 6). A real temp git repo backs the moved and rewritten cases.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { padFreshness } from "../lib/pad-fresh.ts";
import { readPad, recordRunnerSections } from "../lib/pad.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

// git in the temp repo, shaped like FreshGit: resolved code and stdout, never rejects.
const gitIn = (dir) => (args) => new Promise((resolve) =>
  execFile("git", ["-C", dir, ...args], (error, stdout) => resolve(error ? { code: error.code ?? 1, stdout: "" } : { code: 0, stdout })));

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });

// A temp git repo; commit writes the named files, commits them, and returns the new HEAD.
function repo(t) {
  const dir = tempDir(fileEnd, "pad-fresh-");
  git(dir, "init", "--quiet", "--template=", "-b", "main");
  return {
    dir,
    commit(message, files) {
      for (const [name, body] of Object.entries(files)) {
        const file = join(dir, name);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, body);
      }
      git(dir, "add", "-A");
      git(dir, "commit", "--quiet", "-m", message);
      return git(dir, "rev-parse", "HEAD").trim();
    },
    reset(ref) { git(dir, "reset", "--quiet", "--hard", ref); },
  };
}

const padAt = (head, extra = {}) => ({ v: 1, address: `codex#${"a".repeat(16)}`, updatedAt: 0, head, ...extra });

test("a pad without a stamp earns no block and no git call", async () => {
  let calls = 0;
  const block = await padFreshness(padAt(""), async () => { calls += 1; return { code: 0, stdout: "" }; });
  assert.equal(block, "");
  assert.equal(calls, 0, "an unstamped pad is never checked");
});

test("HEAD unchanged adds nothing", async (t) => {
  const { dir, commit } = repo(t);
  const head = commit("init", { "lib/a.ts": "1" });
  const block = await padFreshness(padAt(head, { changes: "Edited lib/a.ts", verification: "npm test: 1 passed, 0 failed" }), gitIn(dir));
  assert.equal(block, "");
});

test("a moved HEAD shows the count and the overlapping files", async (t) => {
  const { dir, commit } = repo(t);
  const old = commit("init", { "lib/a.ts": "1", "docs/x.md": "old" });
  commit("feat: touch a", { "lib/a.ts": "2" });
  const now = commit("feat: add b", { "lib/b.ts": "1" });
  const block = await padFreshness(padAt(old, {
    changes: "Edited lib/a.ts\nWrote lib/b.ts\nCommitted: feat: touch a",
    verification: "npm test: 12 passed, 0 failed",
  }), gitIn(dir));
  assert.match(block, /^## Freshness\n/);
  assert.match(block, new RegExp(`HEAD moved from ${old.slice(0, 7)} to ${now.slice(0, 7)} \\(2 commits\\) since this pad was written\\.`));
  assert.match(block, /Files changed since then that also appear in your Changes: lib\/a\.ts, lib\/b\.ts/);
  assert.ok(!block.includes("docs/x.md"), "a file the pad never mentions is not listed");
  assert.match(block, /Verification results predate HEAD; rerun them before relying on them\./);
});

test("a stamped commit off the current branch reads as a rewrite", async (t) => {
  const { dir, commit, reset } = repo(t);
  const base = commit("init", { "lib/a.ts": "1" });
  const old = commit("feat: work that gets dropped", { "lib/a.ts": "2" });
  reset(base);
  const now = commit("feat: rewritten history", { "lib/a.ts": "3" });
  const block = await padFreshness(padAt(old, { changes: "Edited lib/a.ts" }), gitIn(dir));
  assert.match(block, new RegExp(`HEAD moved from ${old.slice(0, 7)} to ${now.slice(0, 7)} since this pad was written; the branch was rewritten\\.`));
  assert.ok(!block.includes("commits)"), "a rewrite carries no commit count");
  assert.match(block, /lib\/a\.ts/);
});

test("an empty verification section omits the rerun line", async (t) => {
  const { dir, commit } = repo(t);
  const old = commit("init", { "lib/a.ts": "1" });
  commit("feat: move on", { "lib/a.ts": "2" });
  const block = await padFreshness(padAt(old, { changes: "Edited lib/a.ts", verification: "" }), gitIn(dir));
  assert.match(block, /HEAD moved/);
  assert.ok(!block.includes("Verification results"), "nothing to rerun, nothing to warn about");
});

test("a git failure adds nothing and does not throw", async () => {
  assert.equal(await padFreshness(padAt(SHA_A, { changes: "Edited lib/a.ts", verification: "npm test: ok" }), async () => ({ code: 128, stdout: "" })), "");
  const half = async (args) => (args[0] === "rev-parse" ? { code: 0, stdout: `${SHA_B}\n` } : { code: 1, stdout: "" });
  const block = await padFreshness(padAt(SHA_A, { changes: "Edited lib/a.ts" }), half);
  assert.match(block, /the branch was rewritten/, "a failed count reads as a rewrite, not a crash");
});

test("a moved injection makes at most three git calls", async (t) => {
  const { dir, commit } = repo(t);
  const old = commit("init", { "lib/a.ts": "1" });
  commit("feat: move on", { "lib/a.ts": "2" });
  let calls = 0;
  const run = async (args) => { calls += 1; return gitIn(dir)(args); };
  await padFreshness(padAt(old, { changes: "Edited lib/a.ts", verification: "npm test: ok" }), run);
  assert.equal(calls, 3);
});

test("the overlap list caps at ten files", async (t) => {
  const { dir, commit } = repo(t);
  const files = Object.fromEntries(Array.from({ length: 12 }, (_unused, i) => [`f${String(i + 1).padStart(2, "0")}.ts`, "x"]));
  const old = commit("init", { "keep.ts": "1" });
  commit("feat: twelve", files);
  const changes = Object.keys(files).map((f) => `Edited ${f}`).join("\n");
  const block = await padFreshness(padAt(old, { changes }), gitIn(dir));
  const listed = /also appear in your Changes: (.+)$/.exec(block)?.[1].split(", ");
  assert.equal(listed.length, 10, "at most ten files are listed");
  assert.ok(!block.includes("f11.ts") && !block.includes("f12.ts"), "the overflow is dropped");
});

test("recordRunnerSections stores the stamp beside the lines", (t) => {
  const cfg = { stateDir: join(tempDir(fileEnd, "pad-fresh-cfg-"), "state"), project: "demo", peer: "codex", session: "a".repeat(16) };
  const address = `codex#${"a".repeat(16)}`;
  recordRunnerSections(cfg, address, { changes: ["Edited lib/a.ts"], head: SHA_A, stampedAt: 1234 });
  const pad = readPad(cfg, address);
  assert.equal(pad.head, SHA_A);
  assert.equal(pad.stampedAt, 1234);
  assert.equal(pad.changes, "Edited lib/a.ts");
  recordRunnerSections(cfg, address, { head: SHA_B, stampedAt: 5678 });
  const again = readPad(cfg, address);
  assert.equal(again.head, SHA_B, "a newer stamp replaces the old one");
  assert.equal(again.changes, "Edited lib/a.ts", "a stamp-only write keeps the lines");
  recordRunnerSections(cfg, address, {});
  assert.equal(readPad(cfg, address).head, SHA_B, "nothing to write leaves the pad alone");
});
