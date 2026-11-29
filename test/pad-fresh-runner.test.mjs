// The runner stamps the pad's worktree HEAD when it writes the runner sections and checks it before every
// injection (docs/roadmap.md stage 3, piece 6). The createRunner git option is faked, so no test shells out.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { EventType } from "@ag-ui/core";
import { sessionLabel } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { readPad, recordRunnerSections } from "../lib/pad.ts";
import { createRunner } from "../runner/runner.ts";
import { PERMISSION_MODES } from "../runner/contract.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, setup, until } from "./helpers/runner-ctx.mjs";

const SHA_OLD = "1".repeat(40);
const SHA_NEW = "2".repeat(40);
const direct = (label, body) => JSON.stringify({ v: 1, kind: "msg", from: "operator", to: "codex", toSession: label, operatorThread: true, ts: new Date().toISOString(), body });

// A fake createRunner git answering the stamp and freshness calls from fixed answers; records every call and options.
function fakeGit({ head = SHA_NEW, count = "3", files = ["lib/pad.ts"], fail = false } = {}) {
  const calls = [];
  const git = async (file, args, options) => {
    calls.push({ args, options });
    if (fail) return { code: 128, stdout: "" };
    if (args.includes("rev-parse")) return { code: 0, stdout: `${head}\n` };
    if (args.includes("rev-list")) return { code: 0, stdout: `${count}\n` };
    if (args.includes("diff")) return { code: 0, stdout: `${files.join("\n")}\n` };
    return { code: 1, stdout: "" };
  };
  return { git, calls };
}

// A runner over the adapters with the git option faked; like helpers/runner-ctx makeRunner plus the git override.
function makeRunner(ctx, adapters, git) {
  const durable = openDurable(ctx.db);
  return createRunner({
    projects: [ctx.cfg], adapters: new Map(adapters.map((a) => [a.harness, a])), durable, env: ctx.env,
    startGapMs: 0, watch: true, pumpMs: 0, git,
  });
}

// An adapter whose turns are scripted: each send emits RUN_STARTED and the queued events, then waits for finish().
function scriptedAdapter({ harness = "codex" } = {}) {
  const scripts = [];
  const state = { emitted: 0 };
  let ctx = null, nativeId = "", finishRun = null, runs = 0;
  const handle = {
    nativeId: "",
    async send(input) {
      const runId = `r${++runs}`;
      const threadId = `${harness}#${sessionLabel(nativeId)}`;
      const script = scripts.shift() ?? [];
      finishRun = () => { finishRun = null; ctx.emit({ type: EventType.RUN_FINISHED, threadId, runId, outcome: { type: "success" } }); };
      setImmediate(() => {
        ctx.emit({
          type: EventType.RUN_STARTED, threadId, runId,
          input: { threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
        });
        for (const event of script) { ctx.emit(event); state.emitted += 1; }
      });
      return { runId };
    },
    async steer() {},
    async interrupt() { finishRun?.(); },
    async respond() {},
    async setPermissionMode() {},
    async contextUsage() { return { tokens: 1, window: 2 }; },
    resumeData: () => ({ scripted: true }),
    async close() { finishRun?.(); },
  };
  return {
    harness,
    state,
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: PERMISSION_MODES },
    async available() { return { ok: true }; },
    async open(_options, context) { ctx = context; nativeId = `scripted-${randomUUID()}`; handle.nativeId = nativeId; return handle; },
    async resume(record, context) { ctx = context; nativeId = record.nativeId; handle.nativeId = nativeId; return handle; },
    async listModels() { return []; },
    async shutdown() {},
    script: (events) => scripts.push(events),
    finish: () => finishRun?.(),
  };
}

const EDIT = [
  { type: EventType.TOOL_CALL_CHUNK, toolCallId: "c1", toolCallName: "Edit", delta: JSON.stringify({ file_path: "lib/pad.ts", old_string: "a", new_string: "b" }) },
  { type: EventType.TOOL_CALL_RESULT, toolCallId: "c1", messageId: "c1:result", role: "tool", content: "updated", metadata: { aiCollab: { toolCallName: "Edit", failed: false } } },
];

// One fake-ntfy home with a git project, a runner over the fake git, and a started session; returns what tests poll.
async function sessionWithTurn(t, { adapter, git, turn = [], start = {} } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const runner = makeRunner(ctx, [adapter], git.git);
  await runner.boot();
  t.after(() => runner.stop());
  if (adapter.script) adapter.script(turn);
  const { session, nativeId } = await runner.start({ project: "demo", harness: "codex", prompt: "turn one", place: "folder", ...start });
  const label = sessionLabel(nativeId);
  return { runner, ctx, fake, session, address: `codex#${label}`, padCfg: { ...ctx.cfg, peer: "codex", session: label } };
}

test("the stamp is written with the runner sections at the turn end", async (t) => {
  const git = fakeGit({ head: SHA_OLD });
  const adapter = scriptedAdapter();
  const { runner, session, address, padCfg } = await sessionWithTurn(t, { adapter, git, turn: EDIT });
  await until(() => adapter.state.emitted === 2, "tool events emitted");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  await until(() => readPad(padCfg, address)?.head === SHA_OLD, "the stamp");
  const pad = readPad(padCfg, address);
  assert.equal(pad.changes, "Edited lib/pad.ts", "the lines and the stamp ride the same pad");
  assert.ok(Number.isSafeInteger(pad.stampedAt) && pad.stampedAt > 0, "the stamp carries its time");
  assert.ok(git.calls.every((c) => c.options.timeout > 0), "every freshness git call carries a timeout");
});

test("a failed git at the turn end stores no stamp and does not throw", async (t) => {
  const git = fakeGit({ fail: true });
  const adapter = scriptedAdapter();
  const { runner, session, address, padCfg } = await sessionWithTurn(t, { adapter, git, turn: EDIT });
  await until(() => adapter.state.emitted === 2, "tool events emitted");
  adapter.finish();
  await until(() => runner.get(session).status === "idle", "idle");
  await until(() => git.calls.length >= 1, "the stamp attempt");
  const pad = readPad(padCfg, address);
  assert.equal(pad.changes, "Edited lib/pad.ts", "the lines are still written");
  assert.equal(pad.head, undefined, "a failed git stores nothing");
});

// Starts a session, closes it, stamps its pad, wakes it with one direct message; returns the wake's send text.
async function wakeSend(t, { padOff = false, git = fakeGit() } = {}) {
  const adapter = createFakeAdapter({ harness: "codex" });
  const { runner, fake, session, address, padCfg } = await sessionWithTurn(t, { adapter, git, start: padOff ? { pad: false } : {} });
  await until(() => runner.get(session).status === "idle", "idle");
  await runner.close(session);
  await until(() => runner.get(session).status === "ended", "ended");
  const label = address.split("#")[1];
  recordRunnerSections(padCfg, address, {
    changes: ["Edited lib/pad.ts"],
    verification: ["npm test: 12 passed, 0 failed"],
    head: SHA_OLD,
    stampedAt: 1,
  });
  fake.inject("ai-collab-demo--to--codex", direct(label, "wake up"));
  await until(() => adapter.calls.some((c) => c.op === "send" && c.text.includes("wake up")), "wake send");
  return adapter.calls.find((c) => c.op === "send" && c.text.includes("wake up")).text;
}

test("a wake with a moved HEAD prepends the freshness block", async (t) => {
  const text = await wakeSend(t, { git: fakeGit({ head: SHA_NEW, count: "3", files: ["lib/pad.ts", "docs/x.md"] }) });
  assert.match(text, /^## Freshness\n/);
  assert.match(text, new RegExp(`HEAD moved from ${SHA_OLD.slice(0, 7)} to ${SHA_NEW.slice(0, 7)} \\(3 commits\\) since this pad was written\\.`));
  assert.match(text, /also appear in your Changes: lib\/pad\.ts/);
  assert.ok(!text.includes("docs/x.md"), "a file the pad never mentions is not listed");
  assert.match(text, /Verification results predate HEAD; rerun them before relying on them\./);
  assert.ok(text.indexOf("[ai-collab] Your session pad") > text.indexOf("## Freshness"), "the block comes before the pad");
  assert.ok(text.indexOf("body=\"wake up\"") > text.indexOf("[ai-collab] Your session pad"), "the unread message still arrives");
});

test("a wake with HEAD unchanged adds nothing", async (t) => {
  const text = await wakeSend(t, { git: fakeGit({ head: SHA_OLD }) });
  assert.ok(text.startsWith("[ai-collab] Your session pad"), `no block expected: ${text.slice(0, 80)}`);
  assert.ok(!text.includes("## Freshness"));
});

test("a wake whose git fails adds nothing and does not throw", async (t) => {
  const text = await wakeSend(t, { git: fakeGit({ fail: true }) });
  assert.ok(text.startsWith("[ai-collab] Your session pad"), `no block expected: ${text.slice(0, 80)}`);
  assert.match(text, /body="wake up"/, "the wake still delivers its message");
});

test("a pad-off session records no stamp and injects no check", async (t) => {
  const git = fakeGit();
  const text = await wakeSend(t, { padOff: true, git });
  assert.ok(!text.includes("Your session pad"), "the opted-out session gets no pad");
  assert.ok(!text.includes("## Freshness"));
  assert.equal(git.calls.length, 0, "a pad-off session never runs the check");
  assert.match(text, /body="wake up"/);
});
