// A session the runner owns never gets the hook's identity line (the hook stands down for it), so the runner tells it
// its own address. A replacement session (a pattern takeover, a pad restart's fresh conversation) must be told its own
// label, never the label of the session it replaced.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventType } from "@ag-ui/core";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { runStatus, startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { listOwned, readOwned } from "../lib/sessions/registry.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { listenControl, runnerSocket } from "../runner/control.ts";
import { createRunner } from "../runner/runner.ts";
import { PERMISSION_MODES } from "../runner/contract.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner, setup, until } from "./helpers/runner-ctx.mjs";

const labelOf = (address) => address.split("#")[1];

test("a team member's first prompt names its own address", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setup(fake);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const adapter = createFakeAdapter({ harness: "claude" });
  const { runner } = makeRunner(ctx, [adapter]);
  await runner.boot();
  t.after(() => runner.stop());
  const { session } = await runner.start({ project: "demo", harness: "claude", prompt: "do the thing", managed: true });
  const first = await until(() => adapter.calls.find((c) => c.op === "send"), "first send");
  assert.ok(first.text.startsWith("do the thing"), first.text);
  assert.ok(first.text.includes(`address is ${session}`), first.text);
  assert.ok(first.text.includes(`session "${labelOf(session)}"`), first.text);
});

// A fake harness whose every turn ends in RUN_ERROR, as a harness CLI that no longer runs does.
function brokenAdapter(harness) {
  const adapter = createFakeAdapter({ harness, capabilities: { places: ["openshell"] } });
  const open = adapter.open;
  adapter.open = (options, context) => open(options, {
    ...context,
    emit(event) {
      if (event.type === EventType.RUN_FINISHED) event = { type: EventType.RUN_ERROR, message: "agent: command not found", metadata: { aiCollab: { runId: event.runId } } };
      context.emit(event);
    },
  });
  return adapter;
}

test("a pattern takeover's first prompt names the replacement's own address, not the stopped session's", async (t) => {
  const fake = await startFakeNtfy();
  const base = setup(fake);
  const env = { ...base.env, AI_COLLAB_PEERS: "cursor,claude,operator,runner" };
  const ctx = { ...base, env, cfg: loadConfig(env, { cwd: base.root }) };
  const git = (...args) => execFileSync("git", ["-C", ctx.root, ...args], { env: ctx.env, stdio: "ignore" });
  git("init");
  git("-c", "user.name=Tests", "-c", "user.email=tests@example.test", "commit", "--allow-empty", "-m", "initial");
  mkdirSync(join(ctx.home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(join(ctx.home, ".config", "ai-collab", "defaults.json"), JSON.stringify({ fallbacks: [] }));
  await saveTeamText(ctx.cfg, "duo", `digraph duo {
    pm [agent=cursor, prompt="Plan", fallback=claude];
    pm -> done [on="planned"];
  }`, ctx.env, {});
  const claude = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const { runner } = makeRunner(ctx, [brokenAdapter("cursor"), claude]);
  await runner.boot();
  const control = await listenControl(runner, runnerSocket(ctx.env));
  t.after(async () => {
    await control.close();
    await runner.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  });
  const started = await startRun(ctx.cfg, "duo", "Plan the week", ctx.env);
  const run = await until(() => { const r = runStatus(ctx.cfg, started.id); return r.failovers?.length ? r : null; }, "failover");
  const replacement = run.instances.pm[0];
  assert.match(replacement, /^claude#/);
  assert.notEqual(replacement, started.session);
  const first = await until(() => claude.calls.find((c) => c.op === "send"), "replacement's first send");
  assert.ok(first.text.includes(`from ${started.session}`), "the takeover still names the stopped session");
  assert.ok(first.text.includes(`address is ${replacement}`), first.text);
  assert.ok(first.text.includes(`session "${labelOf(replacement)}"`), first.text);
  const record = listOwned(ctx.cfg).find((item) => item.address === replacement);
  assert.equal(record.label, labelOf(replacement), "the label the prompt names is the one the registry holds");
});

// A Claude-shaped adapter: restart opens a fresh conversation under a new native id, as runner/adapters/claude.ts does.
function restartingAdapter() {
  const calls = [];
  let ctx = null, finishRun = null, runs = 0;
  const handle = {
    nativeId: "",
    async send(input) {
      const runId = `r${++runs}`;
      calls.push({ op: "send", nativeId: handle.nativeId, text: input.text });
      finishRun = () => { finishRun = null; ctx.emit({ type: EventType.RUN_FINISHED, threadId: handle.threadId, runId, outcome: { type: "success" } }); };
      setImmediate(() => ctx.emit({
        type: EventType.RUN_STARTED, threadId: handle.threadId, runId,
        input: { threadId: handle.threadId, runId, tools: [], context: [], messages: [{ id: `${runId}:input`, role: "user", content: input.text }] },
      }));
      return { runId };
    },
    async steer() {},
    async interrupt() { finishRun?.(); },
    async respond() {},
    async setPermissionMode() {},
    async contextUsage() { return { tokens: 1500, window: 200_000 }; },
    resumeData: () => ({}),
    async close() { calls.push({ op: "close" }); },
  };
  return {
    harness: "claude", calls,
    capabilities: { steer: false, images: false, resume: "transcript", permissionModes: PERMISSION_MODES },
    async available() { return { ok: true }; },
    async open(_options, context) {
      ctx = context; handle.nativeId = `open-${randomUUID()}`; handle.threadId = `claude#${sessionLabel(handle.nativeId)}`;
      return handle;
    },
    async resume(record, context) { ctx = context; handle.nativeId = record.nativeId; handle.threadId = record.address; return handle; },
    async restart(record, context) { ctx = context; handle.nativeId = `fresh-${randomUUID()}`; handle.threadId = record.address; return handle; },
    async listModels() { return []; },
    async shutdown() {},
    finish: () => finishRun?.(),
  };
}

for (const managed of [false, true]) {
  test(`a pad restart's fresh conversation is told the record's address, not the new native id's label${managed ? " (managed member)" : ""}`, async (t) => {
    const fake = await startFakeNtfy();
    t.after(() => fake.close());
    const ctx = setup(fake);
    gitRepo(ctx.root);
    t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
    ctx.env.AI_COLLAB_PAD_RESTART_TOKENS = "1000";
    const adapter = restartingAdapter();
    const runner = createRunner({
      projects: [ctx.cfg], adapters: new Map([["claude", adapter]]), durable: openDurable(ctx.db), env: ctx.env,
      startGapMs: 0, watch: false, pumpMs: 0, log: () => {},
    });
    await runner.boot();
    t.after(() => runner.stop());
    const { session, nativeId } = await runner.start({ project: "demo", harness: "claude", prompt: "the task", ...(managed ? { managed: true } : {}) });
    const sends = () => adapter.calls.filter((c) => c.op === "send");
    await until(() => sends().length === 1, "first send");
    await new Promise((resolve) => setTimeout(resolve, 20));
    adapter.finish();
    await until(() => sends().length === 2, "the fresh conversation's first send");
    const fresh = sends()[1];
    assert.notEqual(fresh.nativeId, nativeId, "the fresh conversation runs under a new native id");
    const freshLabel = sessionLabel(fresh.nativeId);
    assert.ok(fresh.text.startsWith("the task"), fresh.text);
    assert.ok(fresh.text.includes(`address is ${session}`), fresh.text);
    assert.ok(!fresh.text.includes(freshLabel), "the prompt never names the new native id's label");
    const record = readOwned(ctx.cfg, labelOf(session));
    assert.equal(record.address, session, "the runner keeps the address the prompt names");
    assert.equal(record.nativeId, fresh.nativeId);
  });
}
