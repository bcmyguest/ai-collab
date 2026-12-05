// request_pr from a runner-owned session: the runner copies the sandbox commits to the session's host worktree branch,
// pushes it with git and opens or updates its PR with gh (both faked here), and never pushes main or master.
import test from "node:test";
import assert from "node:assert/strict";
import { parseWireEnvelope } from "../lib/agui.ts";
import { readOwned } from "../lib/sessions/registry.ts";
import { execRun } from "../lib/land.ts";
import { sendMessage } from "../lib/messaging.ts";
import { PROTECTED_BRANCHES, SANDBOX_GIT_NOTE, pushSessionPr, requestSessionPr } from "../lib/sandbox-pr.ts";
import { git, idle, lab, until } from "./helpers/sandbox-lab.mjs";

const PR_URL = "https://github.com/acme/demo/pull/7";

// git and gh as request_pr runs them: push, gh and origin/main lookups are faked, other git runs for real.
function fakeHost({ branch, open = [] } = {}) {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh" && argv[0] === "pr" && argv[1] === "list") return ok(JSON.stringify(open));
    if (file === "gh" && argv[0] === "pr" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (file === "gh") return ok();
    if (argv[0] === "push") return ok();
    if (argv[0] === "rev-parse" && branch !== undefined) return ok(`${branch}\n`);
    if (argv[0] === "log" && argv.some((a) => a.startsWith("refs/remotes/origin/main.."))) return ok("add one.txt\n");
    return execRun(file, argv, options);
  };
  return { run, calls };
}

for (const branch of ["main", "master"]) {
  test(`request_pr refuses to push ${branch} and copies nothing`, async () => {
    const { run, calls } = fakeHost({ branch });
    let synced = false;
    await assert.rejects(pushSessionPr({ cwd: "/nowhere", note: "x", run, syncBack: async () => { synced = true; } }), new RegExp(`refusing to push ${branch}`));
    assert.equal(synced, false);
    assert.deepEqual(calls.filter((c) => c[1] === "push" || c[0] === "gh"), []);
  });
}

test("the protected names include a detached HEAD", () => {
  assert.deepEqual([...PROTECTED_BRANCHES].sort(), ["HEAD", "main", "master"]);
});

test("an open PR gets the note as its new body instead of a second PR", async () => {
  const { run, calls } = fakeHost({ branch: "feat/x", open: [{ url: PR_URL }] });
  const opened = await pushSessionPr({ cwd: "/nowhere", note: "npm test: 12 pass", run });
  assert.deepEqual(opened, { url: PR_URL, created: false, branch: "feat/x" });
  assert.deepEqual(calls.find((c) => c[1] === "push"), ["git", "push", "origin", "refs/heads/feat/x:refs/heads/feat/x"]);
  assert.deepEqual(calls.find((c) => c[1] === "pr" && c[2] === "edit"), ["gh", "pr", "edit", PR_URL, "--body", "npm test: 12 pass"]);
  assert.equal(calls.some((c) => c[2] === "create"), false);
});

test("request_pr from an OpenShell session pushes its host worktree branch and returns the PR URL", async (t) => {
  const host = fakeHost();
  const { fake, cfg, runner, prompts } = await lab(t, { watch: true, landRun: host.run });
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "openshell", system: false });
  const label = session.split("#")[1];
  const worktree = readOwned(cfg, label).cwd;
  const branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
  assert.ok(prompts[0].includes(SANDBOX_GIT_NOTE), "the first prompt says how work leaves the sandbox");
  await idle(runner, session);
  const agent = { ...cfg, peer: "claude", session: label };
  const result = await requestSessionPr(agent, "node --test: 3 pass", { owned: true, seconds: 20 });
  assert.deepEqual({ status: result.status, url: result.url, created: result.created, branch: result.branch }, { status: "done", url: PR_URL, created: true, branch });
  assert.equal(git(worktree, "log", "--format=%s", "-1"), "add one.txt", "the sandbox commit is on the pushed branch");
  assert.deepEqual(host.calls.find((c) => c[1] === "push"), ["git", "push", "origin", `refs/heads/${branch}:refs/heads/${branch}`]);
  const create = host.calls.find((c) => c[0] === "gh" && c[2] === "create");
  assert.equal(create[create.indexOf("--body") + 1], "node --test: 3 pass");
  await until(() => fake.state.publishes.some((p) => parseWireEnvelope(p.message)?.body?.includes(`PR opened for ${session} from ${branch}: ${PR_URL}`)), "the URL on the channel");
});

test("request_pr from a session the runner does not own falls back to the operator card", async (t) => {
  const host = fakeHost();
  const { fake, cfg } = await lab(t, { watch: true, landRun: host.run });
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: "0123456789abcdef" }, "proof", { owned: true, seconds: 5 });
  assert.equal(result.status, "card");
  assert.match(result.why, /no live runner session/);
  assert.equal(host.calls.length, 0);
  assert.ok(fake.state.publishes.some((p) => parseWireEnvelope(p.message)?.kind === "pr-request"));
});

const spawnChild = (parent) => ({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "folder", managed: true, parent, spawn: true, system: false });
const said = (fake, text) => fake.state.publishes.some((p) => parseWireEnvelope(p.message)?.body?.includes(text));

test("a spawned child closes once its PR is open and no message reaches it, and tells its parent", async (t) => {
  const host = fakeHost();
  const { fake, cfg, runner } = await lab(t, { watch: true, landRun: host.run, prIdleCloseMs: 300 });
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await runner.start(spawnChild(parent));
  await idle(runner, session);
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: session.split("#")[1] }, "proof", { owned: true, seconds: 20 });
  assert.equal(result.status, "done");
  await until(() => runner.get(session).status === "ended", "the child closed");
  await until(() => said(fake, `${session} closed: its PR ${PR_URL} is open`), "the parent told");
});

test("a direct message to a spawned child with an open PR keeps it open", async (t) => {
  const host = fakeHost();
  const { cfg, runner, prompts } = await lab(t, { watch: true, landRun: host.run, prIdleCloseMs: 6000 });
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await runner.start(spawnChild(parent));
  await idle(runner, session);
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: session.split("#")[1] }, "proof", { owned: true, seconds: 20 });
  // The runner arms the close timer before it answers, so its deadline is at most this far off.
  const closeBy = Date.now() + 6000;
  assert.equal(result.status, "done");
  await sendMessage({ ...cfg, peer: "operator", session: "" }, session, "hold on, one more change");
  await until(() => prompts.some((p) => p.includes("hold on, one more change")), "the message reached the child");
  assert.ok(Date.now() < closeBy, "the message reached the child after the close deadline: the fixture was too slow");
  // Poll through the deadline rather than sleep past it once: the child must never be ended.
  while (Date.now() < closeBy + 500) {
    assert.notEqual(runner.get(session).status, "ended");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});
