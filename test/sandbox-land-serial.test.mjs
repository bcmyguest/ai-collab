// landCommits runs one land at a time per host worktree: the turn-end land and request_pr's land of one session can
// overlap, and both fetch into the same worktree. Each worktree bundles into its own folder of the shared sandbox.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { landCommits } from "../lib/sandbox-claims.ts";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

function worktree(home, name) {
  const cwd = path.join(home, name);
  mkdirSync(cwd);
  execFileSync("git", ["init", "--quiet", "--template=", "-b", "main", cwd]);
  execFileSync("git", ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "init"]);
  return cwd;
}

// An exec whose rev-list answers after the test releases it, so a land stays in flight as long as the test wants.
function gatedExec(ahead) {
  const calls = [];
  const gates = [];
  let inFlight = 0;
  let most = 0;
  const exec = async (_sandbox, command) => {
    calls.push(command);
    inFlight += 1;
    most = Math.max(most, inFlight);
    try {
      if (command.includes("rev-list")) {
        await new Promise((resolve) => gates.push(resolve));
        return { code: 0, stdout: `${ahead}\n`, stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "bundle refused" };
    } finally {
      inFlight -= 1;
    }
  };
  return { exec, calls, gates, most: () => most };
}

const args = (exec, cwd) => ({ openshell: "openshell", env: process.env, exec, sandbox: "box", cwd, log: () => {}, landing: { label: "t", trailer: "" } });
async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

// Opens each rev-list gate as it appears until every land settles; two lands in flight at once show up in most().
async function drain(host, lands) {
  let settled = 0;
  for (const land of lands) land.then(() => settled++, () => settled++);
  let opened = 0;
  while (settled < lands.length) {
    await until(() => host.gates.length > opened || settled === lands.length, "a land to reach the sandbox or settle");
    // A poll interval later, a second land that does not wait for the first has reached its gate too.
    await new Promise((r) => setTimeout(r, 5));
    while (opened < host.gates.length) host.gates[opened++]();
  }
}

test("two lands on one worktree run one after the other", async () => {
  const home = tempDir(fileEnd, "temmo-land-serial-");
  const cwd = worktree(home, "wt");
  const host = gatedExec(0);
  const lands = [landCommits(args(host.exec, cwd)), landCommits(args(host.exec, cwd))];
  await drain(host, lands);
  assert.deepEqual(await Promise.all(lands), [0, 0]);
  assert.equal(host.gates.length, 2);
  assert.equal(host.most(), 1);
});

test("a failed land does not stop the next one on that worktree", async () => {
  const home = tempDir(fileEnd, "temmo-land-serial-");
  const cwd = worktree(home, "wt");
  const host = gatedExec(1);
  const [first, second] = [landCommits(args(host.exec, cwd)), landCommits(args(host.exec, cwd))];
  await drain(host, [first, second]);
  await assert.rejects(first, /could not bundle the sandbox commits: bundle refused/);
  await assert.rejects(second, /could not bundle the sandbox commits: bundle refused/);
  assert.equal(host.most(), 1);
});

test("lands on two worktrees overlap, each bundling into its own folder", async () => {
  const home = tempDir(fileEnd, "temmo-land-serial-");
  const a = worktree(home, "wt-a");
  const b = worktree(home, "wt-b");
  const host = gatedExec(1);
  const lands = [landCommits(args(host.exec, a)), landCommits(args(host.exec, b))];
  await until(() => host.gates.length === 2, "both lands to reach the sandbox");
  for (const open of host.gates) open();
  for (const land of lands) await assert.rejects(land, /bundle refused/);
  assert.equal(host.most(), 2);
  const folders = host.calls.filter((c) => c[0] === "sh").map((c) => c[4]);
  assert.deepEqual(folders.sort(), ["/sandbox/out/land/wt-a", "/sandbox/out/land/wt-b"]);
});
