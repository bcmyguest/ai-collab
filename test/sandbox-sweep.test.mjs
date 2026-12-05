// A sweep removes temmo-labelled OpenShell sandboxes that no live builder or project session owns, and keeps the rest.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveBuilders, sweepOrphanSandboxes } from "../lib/sandbox-sweep.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);

// A home whose fake openshell holds the given sandbox records, and a temmo state dir for builder state.
function lab(records = []) {
  const home = tempDir({ after }, "temmo-sweep-");
  const state = path.join(home, "openshell.json");
  writeFileSync(state, JSON.stringify({ sandboxes: records }));
  const env = {
    PATH: process.env.PATH, HOME: home, TEMMO_STATE_DIR: path.join(home, "state"),
    ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}),
    FAKE_OPENSHELL_STATE: state, FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"),
  };
  return { home, state, env };
}
const names = (l) => JSON.parse(readFileSync(l.state, "utf8")).sandboxes.map((s) => s.name);
const labels = (project, kind, owner) => ({ "temmo.managed": "true", "temmo.project": project, "temmo.kind": kind, "temmo.owner": owner });
const record = (name, labelSet) => ({ name, phase: "Ready", labels: labelSet });
const live = {
  builder: (id) => id === "live-1",
  project: (project) => project === "demo",
};

test("a sweep destroys orphans and keeps sandboxes a live builder or session owns", async () => {
  const l = lab([
    record("b-live", labels("demo", "builder", "live-1")),
    record("b-orphan", labels("demo", "builder", "gone-1")),
    record("aic-cl-demo", labels("demo", "session", "claude-demo")),
    record("aic-cl-old", labels("old", "session", "claude-old")),
    record("team-1", labels("demo", "team", "run1")),
    record("legacy", {}),
  ]);
  const out = await sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live });
  assert.deepEqual(out.destroyed, ["b-orphan", "aic-cl-old"]);
  assert.deepEqual(out.failed, []);
  assert.deepEqual(names(l), ["b-live", "aic-cl-demo", "team-1", "legacy"]);
});

test("a second sweep finds nothing to remove", async () => {
  const l = lab([
    record("b-live", labels("demo", "builder", "live-1")),
    record("b-orphan", labels("demo", "builder", "gone-1")),
  ]);
  await sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live });
  const again = await sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live });
  assert.deepEqual(again.destroyed, []);
  assert.deepEqual(names(l), ["b-live"]);
});

test("a failed list removes nothing and says why", async () => {
  const l = lab([record("b-orphan", labels("demo", "builder", "gone-1"))]);
  const out = await sweepOrphanSandboxes({ openshell: path.join(l.home, "no-such-openshell"), env: l.env, live });
  assert.deepEqual(out.destroyed, []);
  assert.ok(out.skipped);
  assert.deepEqual(names(l), ["b-orphan"]);
});

test("liveBuilders: a builder is live while its state has not exited, and not once it has", () => {
  const env = { TEMMO_STATE_DIR: tempDir({ after }, "temmo-sweep-state-") };
  const dir = (id) => path.join(env.TEMMO_STATE_DIR, "builders", id);
  mkdirSync(dir("running"), { recursive: true });
  writeFileSync(path.join(dir("running"), "state.json"), JSON.stringify({ phase: "running" }));
  mkdirSync(dir("done"), { recursive: true });
  writeFileSync(path.join(dir("done"), "state.json"), JSON.stringify({ phase: "finished" }));
  mkdirSync(dir("bare"), { recursive: true });
  const isLive = liveBuilders(env);
  assert.equal(isLive("running"), true);
  assert.equal(isLive("done"), false);
  assert.equal(isLive("bare"), false);
  assert.equal(isLive("never-made"), false);
});
