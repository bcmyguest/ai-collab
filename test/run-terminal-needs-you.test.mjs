// A run request still waiting for its click puts its session's thread in Needs you and counts once on the project.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createRunRequest } from "../lib/run-terminal.ts";
import { createUi } from "../web/server/ui.ts";
import { needsYou, threadGroups } from "../web/lib/thread-groups.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

test("a session the server marks waiting needs you even with no pending card", () => {
  assert.equal(needsYou({ id: "claude#1", pending: [], waiting: true }, [], Date.now()), true);
  assert.equal(needsYou({ id: "claude#1", pending: [] }, [], Date.now()), false);
});

test("a pending run request puts its thread in Needs you and the project count at 1", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const stateDir = tempDir(t, "temmo-run-wait-");
  const folder = path.join(tempDir(t, "temmo-run-wait-root-"), "webapp");
  mkdirSync(folder);
  const env = peer => ({ ...peerEnv(fake, { peer, stateDir, TEMMO_PROJECT: "demo", TEMMO_PEERS: "claude" }), TEMMO_RUN_IN_TERMINAL: "1" });
  const id = "33333333-0000-4000-8000-000000000001";
  const claude = { ...loadConfig(env("claude")), session: sessionLabel(id) };
  await recordSession(claude, { id, cwd: folder, harness: "claude", event: "SessionStart" });
  createRunRequest(claude, { script: "echo hi", cwd: folder, reason: "needs a click" }, env("claude"));

  const ui = createUi({ projects: [loadConfig(env("operator"))], env: env("operator") });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  t.after(() => { clearTimeout(timer); ctrl.abort(); ui.close(); });
  const address = `claude#${claude.session}`;
  let data;
  for await (const frame of sse(ui.events(new Request("http://127.0.0.1:8795/api/events?project=demo", { signal: ctrl.signal })))) {
    if (frame.event === "state" && frame.data.agents?.some(agent => agent.id === address)) { data = frame.data; break; }
  }
  assert.ok(data, "the state frame lists the session");
  const agent = data.agents.find(item => item.id === address);
  assert.equal(agent.waiting, true);
  assert.equal(data.projects.find(item => item.id === "demo").waiting, 1);
  const groups = threadGroups([{ id: "th_run", sessions: [address] }], data.agents, Date.now());
  assert.deepEqual(groups.waiting.map(row => row.id), ["th_run"]);
});
