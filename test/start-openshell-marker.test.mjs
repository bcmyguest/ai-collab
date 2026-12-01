// A session startSession launches in OpenShell keeps its place marker, so /permission full-access and the UI know it runs
// in the sandbox (the runner's own starts record it the same way: test/session-place-marker.test.mjs).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { startSession } from "../lib/sessions/launch.ts";
import { recordSession, sessionPlace } from "../lib/sessions/registry.ts";
import { runnerPermissionArg, slashCommand } from "../lib/slash.ts";
import { tempDir } from "./helpers/tmp.mjs";

const UUID = "3840f727-885a-43aa-8cca-81dee03251f5";

function setup(t) {
  const root = tempDir(t, "start-marker-root-");
  const home = tempDir(t, "start-marker-home-");
  const bin = tempDir(t, "start-marker-bin-");
  mkdirSync(join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo", url: "http://127.0.0.1:9", peers: "claude" }]));
  for (const name of ["claude", "openshell"]) writeFileSync(join(bin, name), "#!/bin/sh\n", { mode: 0o755 });
  const env = { HOME: home, PATH: `${bin}:${process.env.PATH}`, AI_COLLAB_STATE_DIR: join(home, "state"), AI_COLLAB_OPENSHELL_SANDBOX: "box" };
  const cfg = { project: "demo", stateDir: env.AI_COLLAB_STATE_DIR, peers: ["claude"], root };
  // The harness prints its session id to the log the start waits on.
  const run = (_file, _args, opts) => {
    writeSync(opts.stdio[1], `{"type":"system","subtype":"init","session_id":"${UUID}"}\n`);
    const child = new EventEmitter();
    child.unref = () => {};
    return child;
  };
  const registry = () => JSON.parse(readFileSync(join(env.AI_COLLAB_STATE_DIR, "demo", "registry", `claude#${sessionLabel(UUID)}.json`), "utf8"));
  return { cfg, env, run, root, registry };
}

test("an OpenShell start records the sandbox marker, and a later hook write keeps it", async (t) => {
  const { cfg, env, run, registry } = setup(t);
  const result = await startSession(cfg, { harness: "claude", prompt: "continue", place: "openshell", env, run, waitMs: 2000 });
  assert.equal(result.status, "started", result.detail);
  assert.equal(result.session, `claude#${sessionLabel(UUID)}`);
  const entry = registry();
  assert.equal(entry.sandbox, true);
  assert.equal(sessionPlace(entry), "openshell");
  // The harness's own hook reports in without the marker; the registry keeps it.
  await recordSession({ ...cfg, peer: "claude", session: sessionLabel(UUID) }, { id: UUID, cwd: entry.cwd, harness: "claude", event: "notification" });
  assert.equal(registry().sandbox, true);
  // /permission full-access then runs: the session is in OpenShell, so the host allowance is not needed.
  assert.deepEqual(runnerPermissionArg("full-access", { sandboxed: registry().sandbox === true, env: {} }), { mode: "full-access" });
  const asked = await slashCommand({ harness: "claude", sessionId: UUID, cwd: entry.cwd, id: entry.id, sandbox: registry().sandbox }, { name: "permission", args: "full-access" }, { setPermission: async () => ({ live: "full-access" }) });
  assert.equal(asked.status, "succeeded", asked.detail);
});

test("a host start carries no marker", async (t) => {
  const { cfg, env, run, registry } = setup(t);
  const result = await startSession(cfg, { harness: "claude", prompt: "continue", place: "folder", env: { ...env, AI_COLLAB_ALLOW_HOST_AGENT: "1" }, run, waitMs: 2000 });
  assert.equal(result.status, "started", result.detail);
  assert.throws(() => registry(), /ENOENT/, "nothing is recorded before the harness's own hook reports");
});
