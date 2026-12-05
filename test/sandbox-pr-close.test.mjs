// A direct message to a spawned child whose PR is open cancels the runner's idle close. The test reads the close timer
// through runner.get(...).prCloseArmed instead of sleeping past the close window: a fixed sleep raced the timer on a
// loaded CI host (#180), where the 4 s window could end before the message was delivered.
import test from "node:test";
import assert from "node:assert/strict";
import { execRun } from "../lib/land.ts";
import { sendMessage } from "../lib/messaging.ts";
import { requestSessionPr } from "../lib/sandbox-pr.ts";
import { idle, lab, until } from "./helpers/sandbox-lab.mjs";

const PR_URL = "https://github.com/acme/demo/pull/7";

// push and gh are faked; other git runs for real.
async function fakeRun(file, argv, options = {}) {
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
  if (file === "gh" && argv[0] === "pr" && argv[1] === "list") return ok("[]");
  if (file === "gh" && argv[0] === "pr" && argv[1] === "create") return ok(`${PR_URL}\n`);
  if (file === "gh") return ok();
  if (argv[0] === "push") return ok();
  if (argv[0] === "log" && argv.some((a) => a.startsWith("refs/remotes/origin/main.."))) return ok("add one.txt\n");
  return execRun(file, argv, options);
}

test("a direct message to a spawned child with an open PR cancels its idle close", async (t) => {
  // A close window far longer than the test: it can only end the child if the message failed to cancel it.
  const { cfg, runner, prompts } = await lab(t, { watch: true, landRun: fakeRun, prIdleCloseMs: 10 * 60_000 });
  const parent = (await runner.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "commit one.txt", place: "folder", managed: true, parent, spawn: true, system: false });
  await idle(runner, session);
  const result = await requestSessionPr({ ...cfg, peer: "claude", session: session.split("#")[1] }, "proof", { owned: true, seconds: 20 });
  assert.equal(result.status, "done");
  await until(() => runner.get(session).prCloseArmed === true, "the idle close armed");
  await sendMessage({ ...cfg, peer: "operator", session: "" }, session, "hold on, one more change");
  await until(() => prompts.some((p) => p.includes("hold on, one more change")), "the message reached the child");
  assert.equal(runner.get(session).prCloseArmed, undefined, "the message cancelled the idle close");
  assert.notEqual(runner.get(session).status, "ended");
});
