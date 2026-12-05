import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { listSessions, SHARED_PROCESS_IDLE_MS } from "../lib/sessions/registry.ts";

// The runner stands in as process.ppid; this test process plays a harness process the runner started.
const RUNNER = { pid: process.ppid, pidStart: processStart(process.ppid) };
const HARNESS = { pid: process.pid, pidStart: processStart(process.pid) };
const QUIET = SHARED_PROCESS_IDLE_MS + 60_000;

function registry(t) {
  const stateDir = mkdtempSync(join(tmpdir(), "aic-owned-offline-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  mkdirSync(join(stateDir, "p", "registry"), { recursive: true });
  mkdirSync(join(stateDir, "p", "owned"), { recursive: true });
  const write = (native, event, proc, extra = {}) => {
    const id = `claude#${sessionLabel(native)}`;
    writeFileSync(join(stateDir, "p", "registry", `${id}.json`), JSON.stringify({ id, sessionId: native, cwd: "/tmp", harness: "claude", event, seenAt: Date.now(), ...proc, ...extra }));
    return id;
  };
  const owned = (native, status, updatedAt = Date.now()) => {
    const label = sessionLabel(native);
    writeFileSync(join(stateDir, "p", "owned", `${label}.json`), JSON.stringify({ v: 1, label, status, updatedAt }));
  };
  const online = () => Object.fromEntries(listSessions({ stateDir, project: "p", peers: [] }).map((s) => [s.id, s.online]));
  return { write, owned, online };
}

test("a native subagent of a runner-owned parent shares the parent's harness pid and goes offline when quiet", (t) => {
  const { write, owned, online } = registry(t);
  const parent = write("owned-parent", "owned", RUNNER);
  owned("owned-parent", "idle");
  const quiet = write("quiet-subagent", "Stop", HARNESS, { parent, seenAt: Date.now() - QUIET });
  const fresh = write("fresh-subagent", "Stop", HARNESS, { parent, seenAt: Date.now() - 60_000 });
  assert.deepEqual(online(), { [parent]: true, [quiet]: false, [fresh]: true });
});

test("a runner-spawned child stays online while its owned record is open, however quiet, and goes offline once it ends", (t) => {
  const { write, owned, online } = registry(t);
  const parent = write("owned-parent", "owned", RUNNER);
  owned("owned-parent", "idle");
  const idle = write("idle-child", "owned", RUNNER, { parent, seenAt: Date.now() - QUIET });
  owned("idle-child", "idle");
  const closed = write("closed-child", "owned", RUNNER, { parent, seenAt: Date.now() - QUIET });
  owned("closed-child", "ended");
  assert.deepEqual(online(), { [parent]: true, [idle]: true, [closed]: false });
});

test("an ended owned session is offline whatever its registry entry last recorded, until a hook records it after the end", (t) => {
  const { write, owned, online } = registry(t);
  const now = Date.now();
  // A hook wrote before the runner owned it, and the end left that entry with a live pid.
  const stale = write("stale-hook", "Stop", HARNESS, { seenAt: now - 60_000 });
  owned("stale-hook", "ended", now - 30_000);
  // Resumed outside the runner after the end: its hooks record it again.
  const resumed = write("resumed-outside", "UserPromptSubmit", HARNESS, { seenAt: now });
  owned("resumed-outside", "ended", now - 30_000);
  assert.deepEqual(online(), { [stale]: false, [resumed]: true });
});
