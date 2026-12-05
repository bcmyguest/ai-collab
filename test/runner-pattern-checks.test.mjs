// A pattern run whose team/<run id> PR has failing checks wakes its live role with the job, failing step, log tail and
// link, at most patternCheckWakes times per PR head SHA. gh is faked through the runner's landRun.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { checkWakePlan, checkWakeText, failingChecks, patternCheckWakes } from "../lib/pattern-checks.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { createRunner } from "../runner/runner.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { setup } from "./helpers/runner-ctx.mjs";

const BUDGET_MS = 20_000;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const DUO = `digraph duo {
  pm [agent=claude, prompt="Plan"];
  pm -> done [on="planned"];
}`;

async function eventually(check, what, ms = BUDGET_MS) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const failed = (job, name = "test") => ({ __typename: "CheckRun", name, workflowName: "tests", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: `https://github.com/o/r/actions/runs/77/job/${job}` });
const passed = { __typename: "CheckRun", name: "lint", workflowName: "tests", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/o/r/actions/runs/77/job/1" };

// A fake gh: pr list answers with state.prs; the jobs API and run view answer per job id.
function fakeGh(state) {
  const calls = [];
  const run = async (file, argv) => {
    calls.push([file, ...argv]);
    const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
    if (file !== "gh") return { status: 1, stdout: "", stderr: "not faked" };
    if (argv[0] === "pr" && argv[1] === "list") return ok(JSON.stringify(state.prs));
    if (argv[0] === "api" && /actions\/jobs\/(\d+)$/.test(argv[1])) return ok("Run tests");
    if (argv[0] === "run" && argv[1] === "view") return ok(["setup ok", ...Array.from({ length: 40 }, (_, i) => `line ${i}`), "not ok 3 - wakes the role"].join("\n"));
    return { status: 1, stdout: "", stderr: "unexpected gh call" };
  };
  return { run, calls };
}

async function withRunner({ defaults, gh }, fn) {
  const fake = await startFakeNtfy();
  const base = setup(fake);
  const env = { ...base.env, TEMMO_PEERS: "claude,operator,runner" };
  const ctx = { ...base, env, cfg: loadConfig(env, { cwd: base.root }) };
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  let runner, control;
  try {
    const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
    mkdirSync(join(ctx.home, ".config", "temmo"), { recursive: true });
    writeFileSync(join(ctx.home, ".config", "temmo", "defaults.json"), JSON.stringify(defaults));
    await saveTeamText(ctx.cfg, "duo", DUO, ctx.env, {});
    runner = createRunner({ projects: [ctx.cfg], adapters: new Map([["claude", adapter]]), durable: openDurable(ctx.db), env: ctx.env, startGapMs: 0, watch: false, pumpMs: 0, landRun: gh.run });
    await runner.boot();
    control = await listenControl(runner, runnerSocket(ctx.env));
    await fn({ ctx, runner, adapter });
  } finally {
    await control?.close();
    await runner?.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
}

const sends = (adapter) => adapter.calls.filter((call) => call.op === "send").map((call) => call.text);

test("failing checks on a run's PR wake its live role with job, step, log tail and link, bounded per head SHA", async () => {
  const state = { prs: [] };
  const gh = fakeGh(state);
  await withRunner({ defaults: { fallbacks: [], patternNudges: 0 }, gh }, async ({ ctx, runner, adapter }) => {
    const started = await startRun(ctx.cfg, "duo", "Build the thing", ctx.env);
    await eventually(() => runner.get(started.session).status === "idle" && sends(adapter).length === 1, "the brief turn to end");
    const pr = (sha, rollup) => ({ number: 42, headRefName: `team/${started.id}`, headRefOid: sha, isDraft: false, statusCheckRollup: rollup });
    state.prs = [pr(SHA_A, [passed]), { ...pr(SHA_A, [failed(9)]), number: 7, headRefName: "team/other" }];
    assert.deepEqual(await runner.wakeOnFailedChecks(), [], "green checks and another run's PR wake no one");

    state.prs = [pr(SHA_A, [passed, failed(101)])];
    const woke = await runner.wakeOnFailedChecks();
    assert.deepEqual(woke.map(({ run, address, pr: number, sha, count }) => [run, address, number, sha, count]), [[started.id, started.session, 42, SHA_A, 1]]);
    const text = await eventually(() => sends(adapter)[1], "the wake turn");
    assert.match(text, new RegExp(`checks failed on PR #42 \\(team/${started.id}\\) at aaaaaaaaaaaa \\(wake 1 of 2 for this head\\)`));
    assert.match(text, /- test \(tests\), failing step: Run tests: https:\/\/github.com\/o\/r\/actions\/runs\/77\/job\/101/);
    assert.match(text, /not ok 3 - wakes the role/);
    assert.doesNotMatch(text, /setup ok/, "only the log tail");
    assert.match(text, /Events you can send: "planned" -> done/);
    assert.doesNotMatch(text, /lint/, "a passing check is not reported");
    await eventually(() => runner.get(started.session).status === "idle", "the wake turn to end");

    assert.deepEqual(await runner.wakeOnFailedChecks(), [], "the same failure on the same head wakes once");
    state.prs = [pr(SHA_A, [failed(102)])];
    assert.equal((await runner.wakeOnFailedChecks())[0]?.count, 2, "a rerun that fails again wakes again");
    await eventually(() => sends(adapter).length === 3 && runner.get(started.session).status === "idle", "the second wake turn");
    state.prs = [pr(SHA_A, [failed(103)])];
    assert.deepEqual(await runner.wakeOnFailedChecks(), [], "two wakes per head at most");
    state.prs = [pr(SHA_B, [failed(104)])];
    assert.equal((await runner.wakeOnFailedChecks())[0]?.count, 1, "a new head starts the count over");
    assert.equal(runStatus(ctx.cfg, started.id).status, "running");
  });
});

test("patternCheckWakes 0 turns check wakes off and calls no gh", async () => {
  const gh = fakeGh({ prs: [] });
  await withRunner({ defaults: { fallbacks: [], patternNudges: 0, patternCheckWakes: 0 }, gh }, async ({ ctx, runner, adapter }) => {
    const started = await startRun(ctx.cfg, "duo", "Build the thing", ctx.env);
    await eventually(() => runner.get(started.session).status === "idle" && sends(adapter).length === 1, "the brief turn to end");
    assert.deepEqual(await runner.wakeOnFailedChecks(), []);
    assert.equal(gh.calls.length, 0);
  });
});

test("the plan skips call roles, settled runs and other branches; a status context counts; the text stays under the limit", () => {
  const run = { id: "run000001", status: "running", live: [{ role: "lead", index: 0 }, { role: "pm", index: 0 }], sessions: { lead: "run:child1", pm: "claude#a" }, definition: { handoffs: [] } };
  const pr = { number: 3, headRefName: "team/run000001", headRefOid: SHA_A, statusCheckRollup: [{ context: "ci/trace", state: "ERROR", targetUrl: "https://ci.example/1" }] };
  const plan = checkWakePlan(run, pr, () => null, 2);
  assert.equal(plan.action, "wake");
  assert.equal(plan.address, "claude#a", "a call role is not a session");
  assert.deepEqual(plan.failing, [{ name: "ci/trace", url: "https://ci.example/1" }]);
  assert.equal(checkWakePlan({ ...run, status: "done" }, pr, () => null, 2).action, "none");
  assert.equal(checkWakePlan(run, { ...pr, headRefName: "team/run000002" }, () => null, 2).action, "none");
  assert.deepEqual(failingChecks([{ status: "IN_PROGRESS" }]), [], "a pending check is not a failure");
  const long = checkWakeText(run, "pm", pr, [{ name: "test", log: "x\n".repeat(5000) }], plan.state, 2, 1000);
  assert.ok(long.length <= 1000);
  assert.equal(patternCheckWakes({ HOME: "/nonexistent", XDG_CONFIG_HOME: "/nonexistent" }), 2);
});
