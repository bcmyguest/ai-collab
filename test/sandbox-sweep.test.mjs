// A sweep removes temmo-labelled OpenShell sandboxes that no live builder or project session owns, and keeps the rest.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveBuilders, sessionsLive, sweepOrphanSandboxes } from "../lib/sandbox-sweep.ts";
import { builderSandbox } from "../lib/builder/state.ts";
import { findExecutable } from "../lib/sessions/scope.ts";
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

// An unlabelled builder sandbox from before labels: its name is b-<8>-<6hex> of its builder id.
test("an unlabelled builder sandbox is deleted when no running builder owns its name", async () => {
  const l = lab([
    record(builderSandbox("gone-1"), {}),
    record(builderSandbox("live-1"), {}),
    record("b-durable-8087d3", {}),
  ]);
  mkdirSync(path.join(l.env.TEMMO_STATE_DIR, "builders", "live-1"), { recursive: true });
  const out = await sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live });
  assert.ok(out.destroyed.includes(builderSandbox("gone-1")));
  assert.ok(!out.destroyed.includes(builderSandbox("live-1")));
  assert.ok(out.destroyed.includes("b-durable-8087d3"));
});

test("an unlabelled sandbox of a running builder is kept", async () => {
  const l = lab([record(builderSandbox("live-1"), {})]);
  mkdirSync(path.join(l.env.TEMMO_STATE_DIR, "builders", "live-1"), { recursive: true });
  const out = await sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live });
  assert.deepEqual(out.destroyed, []);
  assert.deepEqual(names(l), [builderSandbox("live-1")]);
});

test("a sandbox labelled with the legacy ai-collab prefix is swept like a temmo one", async () => {
  const legacy = (project, kind, owner) => ({ "ai-collab.managed": "true", "ai-collab.project": project, "ai-collab.kind": kind, "ai-collab.owner": owner });
  const l = lab([
    record("aic-old-builder", legacy("demo", "builder", "gone-2")),
    record("aic-live-builder", legacy("demo", "builder", "live-1")),
    record("aic-old-session", legacy("old", "session", "claude-old")),
  ]);
  const out = await sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live });
  assert.deepEqual(out.destroyed, ["aic-old-builder", "aic-old-session"]);
  assert.deepEqual(names(l), ["aic-live-builder"]);
});

test("an unreadable session record counts as live for its project", () => {
  assert.equal(sessionsLive([{ file: "x.json", unreadable: true }]), true);
  assert.equal(sessionsLive([{ id: "a", live: false }]), false);
  assert.equal(sessionsLive([{ id: "a", live: false }, { file: "y.json", unreadable: true }]), true);
});

// A project sandbox of a project with no live session, holding one clone under /sandbox/work: the sandbox's git is the
// real one, at the path the uploaded toolchain has, and the host repo is the one its copies land in.
function sessionLab() {
  const l = lab([record("aic-cl-old", labels("old", "session", "claude-old"))]);
  const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...ID, ...args], { encoding: "utf8" }).trim();
  const host = path.join(l.home, "repo");
  mkdirSync(host, { recursive: true });
  git(host, "init", "--quiet", "-b", "main");
  writeFileSync(path.join(host, "host.txt"), "host\n");
  git(host, "add", "-A");
  git(host, "commit", "--quiet", "-m", "init");
  const box = (...rest) => path.join(l.home, "sandboxes", "aic-cl-old", ...rest);
  mkdirSync(box("tools", "git-core"), { recursive: true });
  execFileSync("ln", ["-s", findExecutable("git", process.env.PATH), box("tools", "git-core", "git")]);
  const copy = box("work", "wt-old");
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", host, copy], { stdio: "ignore" });
  const logs = [];
  const sweep = () => sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live, hostRepo: () => host, log: (line) => logs.push(line) });
  return { l, git, copy, logs, sweep };
}

test("a session sandbox holding a copy whose commit never reached the host is kept", async () => {
  const s = sessionLab();
  writeFileSync(path.join(s.copy, "new.txt"), "n\n");
  s.git(s.copy, "add", "new.txt");
  s.git(s.copy, "commit", "--quiet", "-m", "never landed");
  const out = await s.sweep();
  assert.deepEqual(out.destroyed, []);
  assert.deepEqual(out.kept, ["aic-cl-old"]);
  assert.deepEqual(names(s.l), ["aic-cl-old"]);
  assert.ok(s.logs.some((line) => /aic-cl-old kept: wt-old \(HEAD [0-9a-f]{8} is not in /.test(line)), s.logs.join("\n"));
});

test("a session sandbox holding a copy with only an untracked file is kept", async () => {
  const s = sessionLab();
  writeFileSync(path.join(s.copy, "notes.md"), "draft\n");
  const out = await s.sweep();
  assert.deepEqual(out.destroyed, []);
  assert.deepEqual(names(s.l), ["aic-cl-old"]);
  assert.ok(s.logs.some((line) => /aic-cl-old kept: wt-old \(uncommitted changes\)/.test(line)), s.logs.join("\n"));
});

test("a session sandbox whose copies are all clean and on the host is destroyed", async () => {
  const s = sessionLab();
  const out = await s.sweep();
  assert.deepEqual(out.destroyed, ["aic-cl-old"]);
  assert.deepEqual(names(s.l), []);
});

test("a session sandbox whose work cannot be listed is kept", async () => {
  const l = lab([record("aic-cl-old", labels("old", "session", "claude-old"))]);
  const exec = async () => ({ code: 1, stdout: "", stderr: "sandbox not ready" });
  const out = await sweepOrphanSandboxes({ openshell: OPENSHELL, env: l.env, live, exec, hostRepo: () => "" });
  assert.deepEqual(out.destroyed, []);
  assert.deepEqual(names(l), ["aic-cl-old"]);
});
