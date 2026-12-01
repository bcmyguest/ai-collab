import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { listSessions, SHARED_PROCESS_IDLE_MS } from "../lib/sessions/registry.ts";

test("a runner-owned OpenCode session stays online while the runner lives, however long it idles", (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "aic-owned-oc-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const dir = join(stateDir, "p", "registry");
  mkdirSync(dir, { recursive: true });
  const runner = { pid: process.pid, pidStart: processStart(process.pid) };
  const write = (native, event, extra = {}) => {
    const id = `opencode#${sessionLabel(native)}`;
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, sessionId: native, cwd: "/tmp", harness: "opencode", event, seenAt: Date.now() - SHARED_PROCESS_IDLE_MS - 60_000, ...runner, ...extra }));
    return id;
  };
  const owned = write("ses_owned", "owned");
  const sandboxed = write("ses_sandboxed", "owned", { sandbox: true });
  const hook = write("ses_hook", "SessionStart");
  const online = Object.fromEntries(listSessions({ stateDir, project: "p", peers: [] }).map((s) => [s.id, s.online]));
  assert.deepEqual(online, { [owned]: true, [sandboxed]: true, [hook]: false });
});
