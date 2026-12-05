// A merged branch: request_pr refuses to push it again, the PR close notice reads the PR's real state, and fetch_origin
// with nothing new answers up to date instead of failing on an empty bundle.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { fetchOriginEnd, requestFetchOrigin, waitForFetchOrigin } from "../lib/fetch-origin.ts";
import { execRun } from "../lib/land.ts";
import { publish } from "../lib/messaging.ts";
import { fetchIntoSandbox } from "../lib/sandbox-claims.ts";
import { pushSessionPr, requestSessionPr } from "../lib/sandbox-pr.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { idle, lab, until } from "./helpers/sandbox-lab.mjs";

const PR_URL = "https://github.com/acme/demo/pull/189";
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "temmo-merged-branch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
  execFileSync("git", ["clone", "--quiet", origin, work], { stdio: "ignore" });
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "t"], ["commit.gpgsign", "false"]]) sh(work, "config", k, v);
  writeFileSync(join(work, "a.txt"), "a\n");
  sh(work, "add", "a.txt");
  sh(work, "commit", "--quiet", "-m", "base");
  sh(work, "push", "--quiet", "origin", "HEAD:main");
  return { origin, work };
}

// gh faked (pr list answers prs, pr view answers view), git push faked, other git real.
function fakeHost({ prs = [], view } = {}) {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh" && argv[1] === "list") return ok(JSON.stringify(argv.includes("open") ? prs.filter((p) => p.state === "OPEN") : prs));
    if (file === "gh" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (file === "gh" && argv[1] === "view") return view ? ok(JSON.stringify({ state: view })) : { status: 1, stdout: "", stderr: "no" };
    if (file === "gh") return ok();
    if (argv[0] === "push") return ok();
    if (argv[0] === "log" && argv.some((a) => a.startsWith("refs/remotes/origin/main..")) && !options.cwd?.includes("temmo-merged-branch-")) return ok("add one.txt\n");
    return execRun(file, argv, options);
  };
  return { run, calls };
}

const pushed = (calls) => calls.some((c) => c[1] === "push" || c[2] === "create");

test("request_pr refuses a branch whose PR already merged and pushes nothing", async (t) => {
  const { work } = repo(t);
  sh(work, "checkout", "--quiet", "-b", "feat/x");
  const { run, calls } = fakeHost({ prs: [{ url: PR_URL, state: "MERGED" }] });
  await assert.rejects(pushSessionPr({ cwd: work, note: "proof", run }), /refusing to push feat\/x: its PR .*189 is already merged/);
  assert.equal(pushed(calls), false);
});

test("request_pr refuses a branch whose commits are already in origin/main by patch-id", async (t) => {
  const { work } = repo(t);
  sh(work, "checkout", "--quiet", "-b", "feat/x");
  writeFileSync(join(work, "b.txt"), "b\n");
  sh(work, "add", "b.txt");
  sh(work, "commit", "--quiet", "-m", "add b");
  // The squash-merge: the same patch lands on main as a different commit, and the branch on origin is deleted.
  sh(work, "checkout", "--quiet", "main");
  sh(work, "cherry-pick", "--quiet", "feat/x");
  sh(work, "commit", "--quiet", "--amend", "-m", "add b (#189)");
  sh(work, "push", "--quiet", "origin", "main");
  sh(work, "reset", "--quiet", "--hard", "HEAD~1");
  sh(work, "update-ref", "refs/remotes/origin/main", "HEAD");
  sh(work, "checkout", "--quiet", "feat/x");
  const { run, calls } = fakeHost();
  await assert.rejects(pushSessionPr({ cwd: work, note: "proof", run }), /refusing to push feat\/x: its commits are already in origin\/main/);
  assert.equal(pushed(calls), false);
});

test("request_pr still opens a PR for a branch with new commits and no merged PR", async (t) => {
  const { work } = repo(t);
  sh(work, "checkout", "--quiet", "-b", "feat/x");
  writeFileSync(join(work, "b.txt"), "b\n");
  sh(work, "add", "b.txt");
  sh(work, "commit", "--quiet", "-m", "add b");
  const { run } = fakeHost({ prs: [{ url: "https://github.com/acme/demo/pull/100", state: "CLOSED" }] });
  assert.deepEqual(await pushSessionPr({ cwd: work, note: "proof", run }), { url: PR_URL, created: true, branch: "feat/x" });
});

const spawnChild = (parent) => ({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "folder", managed: true, parent, spawn: true, system: false });
const said = (fake, text) => fake.state.publishes.some((p) => parseWireEnvelope(p.message)?.body?.includes(text));

for (const [state, phrase] of [["MERGED", "was merged"], ["CLOSED", "was closed without merging"]]) {
  test(`the close notice says the PR ${phrase} when gh reports ${state}`, async (t) => {
    const host = fakeHost({ view: state });
    const { fake, cfg, runner } = await lab(t, { watch: true, landRun: host.run, prIdleCloseMs: 300 });
    const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
    const { session } = await runner.start(spawnChild(parent));
    await idle(runner, session);
    const result = await requestSessionPr({ ...cfg, peer: "claude", session: session.split("#")[1] }, "proof", { owned: true, seconds: 20 });
    assert.equal(result.status, "done", result.why);
    await until(() => said(fake, `${session} closed: its PR ${PR_URL} ${phrase}`), "the parent told the real state");
    assert.equal(said(fake, `its PR ${PR_URL} is open`), false);
  });
}

test("fetch_origin with nothing new returns the sha and 0 commits without building a bundle", async (t) => {
  const { work } = repo(t);
  const sha = sh(work, "rev-parse", "HEAD");
  const execs = [];
  const exec = async (_name, command) => {
    execs.push(command);
    return command[0] === "cat" ? { code: 0, stdout: sha, stderr: "" } : { code: 0, stdout: "", stderr: "" };
  };
  const result = await fetchIntoSandbox({ openshell: "/nonexistent/openshell", env: process.env, exec, sandbox: "box", cwd: work, log: () => {}, ref: "main" });
  assert.deepEqual(result, { sha, count: 0 });
  assert.deepEqual(execs, [["cat", "/sandbox/work/.fetched/work/main"]], "the marker is this clone's, not one shared by every clone in the sandbox");
});

test("fetch_origin's answer with 0 commits says already up to date", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = { ...loadConfig(peerEnv(fake, { peer: "codex" })), session: "aabbccddeeff0011" };
  const id = await requestFetchOrigin(cfg);
  await publish(cfg, "temmo-demo--to--all", fetchOriginEnd(cfg, id, "done", { sha: "0".repeat(40), count: 0 }));
  const result = await waitForFetchOrigin(cfg, id, { seconds: 5 });
  assert.equal(result.status, "done");
  assert.match(result.note, /already up to date/);
});
