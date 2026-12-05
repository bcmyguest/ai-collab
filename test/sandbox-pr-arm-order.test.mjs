// The PR close timer must be armed before a requester can message the child. The bus holds the runner's PR
// announcement, so a message sent on the answer is stored before the announcement is and before the timer is armed
// in the old order (answer, announce, arm).
import test from "node:test";
import assert from "node:assert/strict";
import { execRun } from "../lib/land.ts";
import { sendMessage } from "../lib/messaging.ts";
import { requestSessionPr } from "../lib/sandbox-pr.ts";
import { git, idle, lab, until } from "./helpers/sandbox-lab.mjs";

const PR_URL = "https://github.com/acme/demo/pull/7";
const PR_CLOSE_MS = 3000;
const HOLD_MS = 1500;

// git and gh as request_pr runs them: push, gh and origin/main lookups are faked, other git runs for real.
function fakeHost() {
  const calls = [];
  const run = async (file, argv, options = {}) => {
    calls.push([file, ...argv]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (file === "gh" && argv[0] === "pr" && argv[1] === "list") return ok("[]");
    if (file === "gh" && argv[0] === "pr" && argv[1] === "create") return ok(`${PR_URL}\n`);
    if (file === "gh") return ok();
    if (argv[0] === "push") return ok();
    if (argv[0] === "log" && argv.some((a) => a.startsWith("refs/remotes/origin/main.."))) return ok("add one.txt\n");
    return execRun(file, argv, options);
  };
  return { run, calls };
}

const spawnChild = (parent) => ({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "folder", managed: true, parent, spawn: true, system: false });

test("a message sent on the PR answer keeps the child open even when the PR announcement is slow", async (t) => {
  const host = fakeHost();
  const { fake, cfg, runner, prompts } = await lab(t, { watch: true, landRun: host.run, prIdleCloseMs: PR_CLOSE_MS });
  fake.state.holdPublish = (rec) => (rec.message.includes("PR opened for") ? HOLD_MS : 0);
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await runner.start(spawnChild(parent));
  await idle(runner, session);
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: session.split("#")[1] }, "proof", { owned: true, seconds: 20 });
  assert.equal(result.status, "done");
  await sendMessage({ ...cfg, peer: "operator", session: "" }, session, "hold on, one more change");
  await until(() => prompts.some((p) => p.includes("hold on, one more change")), "the message reached the child");
  // The announcement is stored when its hold ends; the close timer is armed no later than that, so its deadline is
  // at most PR_CLOSE_MS after it. Poll through that deadline, never seeing the child ended.
  const storedAt = await until(() => (fake.state.publishes.some((p) => p.message.includes(`PR opened for ${session}`)) ? Date.now() : 0), "the PR announcement");
  const closeBy = storedAt + PR_CLOSE_MS + 500;
  while (Date.now() < closeBy) {
    assert.notEqual(runner.get(session).status, "ended", "the child closed after a message had reached it");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});
