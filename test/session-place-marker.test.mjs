// The registry's OpenShell place marker (docs/phone-ui.md "Where it runs"): an OpenShell start records sandbox: true,
// later hook writes keep it, and sessionPlace names the session's place as "openshell" so the operator can tell an
// OpenShell session from a host one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, after } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { recordSession, sessionPlace } from "../lib/sessions/registry.ts";
import { tempDir } from "./helpers/tmp.mjs";

const UUID = "0b1c2d3e-4f50-4617-8899-aabbccddeeff";
const DEAD = { pid: 4_194_000, start: "1" };

function fixture() {
  const stateDir = tempDir({ after }, "ai-collab-place-marker-");
  return { stateDir, project: "proj", peer: "claude", peers: [], session: sessionLabel(UUID), auto: false };
}

const entry = (cfg) => JSON.parse(readFileSync(path.join(cfg.stateDir, cfg.project, "registry", `claude#${cfg.session}.json`), "utf8"));

test("an OpenShell start records the place marker and sessionPlace names it openshell", async () => {
  const cfg = fixture();
  await recordSession(cfg, { id: UUID, cwd: "/work/proj/.claude/worktrees/wt", harness: "claude", event: "owned", proc: DEAD, sandbox: true });
  assert.equal(entry(cfg).sandbox, true);
  assert.equal(sessionPlace(entry(cfg), "/work/proj"), "openshell");
});

test("a later hook write keeps the place marker; a host start gets none", async () => {
  const boxed = fixture();
  await recordSession(boxed, { id: UUID, cwd: "/sandbox/work/wt", harness: "claude", event: "owned", proc: DEAD, sandbox: true });
  await recordSession(boxed, { id: UUID, cwd: "/sandbox/work/wt", harness: "claude", event: "Stop", proc: DEAD });
  assert.equal(entry(boxed).sandbox, true, "the marker survives the hook writes that follow the start");

  const host = fixture();
  await recordSession(host, { id: UUID, cwd: "/work/proj", harness: "claude", event: "owned", proc: DEAD });
  assert.equal("sandbox" in entry(host), false, "a host start carries no marker");
  assert.equal(sessionPlace(entry(host), "/work/proj"), "folder");
});
