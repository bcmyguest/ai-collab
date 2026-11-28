// tools/tla-tie.mjs: a change to mapped code must touch its spec or say why not, and a fix needs a new TLC switch.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkMap, checkRange, checkRepo } from "../tools/tla-tie.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const SPEC = { name: "Lock", spec: "spec/tla/Lock.tla", files: ["lib/lock.ts"], switches: ["Fix"], replay: null };
const OWED = { name: "Threads", spec: null, files: ["lib/threads/*.ts"], owed: "join and move races" };
const MAP = { entries: [SPEC, OWED] };
const BASE = { entries: [{ ...SPEC, switches: [] }, OWED] };
const commit = (message, files, sha = "a".repeat(40)) => ({ sha, message, files });
const range = (...commits) => checkRange({ map: MAP, baseMap: BASE, commits });

test("unmapped changes pass", () => {
  assert.deepEqual(range(commit("feat: x", ["lib/other.ts"])), []);
});

test("a mapped change passes when its spec changes in the range", () => {
  assert.deepEqual(range(commit("feat: x", ["lib/lock.ts"]), commit("docs: spec", ["spec/tla/Lock.cfg"])), []);
});

test("a mapped change without its spec or a trailer fails", () => {
  const [problem, ...rest] = range(commit("feat: x", ["lib/lock.ts"]));
  assert.match(problem, /spec\/tla\/Lock\.tla did not/);
  assert.deepEqual(rest, []);
});

test("a TLA trailer names entries and needs a reason", () => {
  assert.deepEqual(range(commit("feat: x\n\nTLA: Lock, Threads — only renames a local", ["lib/lock.ts", "lib/threads/a.ts"])), []);
  assert.match(range(commit("feat: x\n\nTLA: Lock — ok", ["lib/lock.ts"]))[0], /too short/);
  assert.match(range(commit("feat: x\n\nTLA: Nope — a long enough reason", ["lib/other.ts"]))[0], /Nope, which is not in/);
});

test("a hotspot with no spec needs a trailer", () => {
  assert.match(range(commit("feat: x", ["lib/threads/a.ts"]))[0], /Threads has no spec yet \(join and move races\)/);
});

test("a fix to mapped code needs a new switch or a reason it is not a concurrency bug", () => {
  const files = ["lib/lock.ts", "spec/tla/Lock.tla"];
  assert.match(range(commit("fix(lock): race", files))[0], /TLA-fix: <Spec> <Switch>/);
  assert.deepEqual(range(commit("fix(lock): race\n\nTLA-fix: Lock Fix", files)), []);
  assert.deepEqual(range(commit("fix(lock): typo\n\nTLA-fix: none — a log message typo", files)), []);
  assert.match(range(commit("fix(lock): race\n\nTLA-fix: Lock Other", files))[0], /not a switch/);
  assert.match(checkRange({ map: MAP, baseMap: MAP, commits: [commit("fix(lock): race\n\nTLA-fix: Lock Fix", files)] })[0], /predates this change/);
  assert.deepEqual(range(commit("fix: other", ["lib/other.ts"])), []);
});

test("the map's switches must be TRUE constants of their spec", () => {
  const files = { "spec/tla/Lock.tla": "CONSTANTS\n  Fix, N\n\nVARIABLES x\n", "spec/tla/Lock.cfg": "CONSTANTS\n  Fix = TRUE\n" };
  const read = (file) => files[file] ?? null;
  assert.deepEqual(checkMap(MAP, read), []);
  assert.match(checkMap({ entries: [{ ...SPEC, switches: ["N"] }] }, read)[0], /N must be TRUE/);
  assert.match(checkMap({ entries: [{ ...SPEC, switches: ["Gone"] }] }, read)[0], /Gone is not a CONSTANT/);
  assert.match(checkMap({ entries: [{ ...OWED, owed: "" }] }, read)[0], /must say in "owed"/);
});

test("checkRepo reads the range, trailers and both maps from git", (t) => {
  const dir = tempDir(fileEnd, "tla-tie-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" });
  const write = (file, text) => { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); };
  git("init", "-q", "-b", "main");
  write("spec/tla/MAP.json", JSON.stringify(BASE));
  write("spec/tla/Lock.tla", "CONSTANTS\n  Fix\n\nVARIABLES x\n");
  write("spec/tla/Lock.cfg", "CONSTANTS\n  Fix = TRUE\n");
  write("lib/lock.ts", "1\n");
  git("add", "-A"); git("commit", "-q", "-m", "chore: base");
  const base = git("rev-parse", "HEAD").trim();
  write("lib/lock.ts", "2\n");
  git("commit", "-q", "-am", "fix(lock): race");
  assert.equal(checkRepo({ cwd: dir, base }).length, 2);
  write("spec/tla/MAP.json", JSON.stringify(MAP));
  write("spec/tla/Lock.cfg", readFileSync(path.join(dir, "spec/tla/Lock.cfg"), "utf8") + "\\* Fix = FALSE: the race\n");
  git("commit", "-q", "-am", "fix(lock): race again\n\nTLA-fix: Lock Fix");
  assert.deepEqual(checkRepo({ cwd: dir, base }), [`${git("rev-parse", "HEAD~1").trim().slice(0, 8)} "fix(lock): race" fixes mapped code: add "TLA-fix: <Spec> <Switch>" for the switch that reproduces the bug in TLC, or "TLA-fix: none — <why it is not a concurrency bug>"`]);
});
