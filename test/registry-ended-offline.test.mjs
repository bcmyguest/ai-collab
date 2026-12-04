import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { listSessions, SHARED_PROCESS_IDLE_MS } from "../lib/sessions/registry.ts";

test("a session on a live pid is offline once it ended or shares its parent's pid and went quiet", (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "aic-ended-offline-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const dir = join(stateDir, "p", "registry");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(stateDir, "p", "owned"), { recursive: true });
  const proc = { pid: process.pid, pidStart: processStart(process.pid) };
  const now = Date.now();
  const write = (native, event, extra = {}) => {
    const id = `claude#${sessionLabel(native)}`;
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, sessionId: native, cwd: "/tmp", harness: "claude", event, seenAt: now, ...proc, ...extra }));
    return id;
  };
  const owned = (native, status) => {
    const label = sessionLabel(native);
    writeFileSync(join(stateDir, "p", "owned", `${label}.json`), JSON.stringify({ v: 1, label, status, updatedAt: now }));
  };
  const parent = write("parent", "UserPromptSubmit");
  const sessionEnd = write("session-end", "SessionEnd");
  const ended = write("runner-ended", "ended");
  const ownedEnded = write("owned-ended", "owned");
  owned("owned-ended", "ended");
  const ownedIdle = write("owned-idle", "owned");
  owned("owned-idle", "idle");
  const quietChild = write("quiet-child", "UserPromptSubmit", { parent, seenAt: now - SHARED_PROCESS_IDLE_MS - 60_000 });
  const freshChild = write("fresh-child", "Stop", { parent, seenAt: now - 60_000 });
  const online = Object.fromEntries(listSessions({ stateDir, project: "p", peers: [] }).map((s) => [s.id, s.online]));
  assert.deepEqual(online, {
    [parent]: true, [sessionEnd]: false, [ended]: false, [ownedEnded]: false, [ownedIdle]: true, [quietChild]: false, [freshChild]: true,
  });
});
