// tools/tla-tie.mjs and dangerfile.ts: Danger warns when mapped code changes without its spec or a fix adds no TLC switch,
// and fails on a broken spec/tla/MAP.json.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkMap, reviewChange } from "../tools/tla-tie.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SPEC = { name: "Lock", spec: "spec/tla/Lock.tla", files: ["lib/lock.ts"], switches: ["Fix"], trace: null };
const OWED = { name: "Threads", spec: null, files: ["lib/threads/*.ts"], owed: "join and move races" };
const MAP = { entries: [SPEC, OWED] };
const BASE = { entries: [{ ...SPEC, switches: [] }, OWED] };
const review = (files, subjects = ["feat: x"], baseMap = BASE) => reviewChange({ map: MAP, baseMap, files, subjects });

test("unmapped changes get no warning", () => {
  assert.deepEqual(review(["lib/other.ts"], ["fix: other"]), []);
});

test("a mapped change without its spec gets a warning; with it, none", () => {
  assert.match(review(["lib/lock.ts"], ["feat: x"], MAP)[0], /spec\/tla\/Lock\.tla did not/);
  assert.deepEqual(review(["lib/lock.ts", "spec/tla/Lock.cfg"], ["feat: x"], MAP), []);
});

test("a hotspot with no spec gets a warning naming what is owed", () => {
  assert.match(review(["lib/threads/a.ts"])[0], /Threads has no spec yet \(join and move races\)/);
});

test("a fix to mapped code without a new switch gets a warning", () => {
  const files = ["lib/lock.ts", "spec/tla/Lock.tla"];
  assert.deepEqual(review(files, ["fix(lock): race"]), []);
  assert.match(review(files, ["fix(lock): race"], MAP)[0], /"fix\(lock\): race" changes lib\/lock\.ts and adds no switch/);
});

test("the map's switches must be TRUE constants of their spec", () => {
  const files = { "spec/tla/Lock.tla": "CONSTANTS\n  Fix, N\n\nVARIABLES x\n", "spec/tla/Lock.cfg": "CONSTANTS\n  Fix = TRUE\n" };
  const read = (file) => files[file] ?? null;
  assert.deepEqual(checkMap(MAP, read), []);
  assert.match(checkMap({ entries: [{ ...SPEC, switches: ["N"] }] }, read)[0], /N must be TRUE/);
  assert.match(checkMap({ entries: [{ ...SPEC, switches: ["Gone"] }] }, read)[0], /Gone is not a CONSTANT/);
  assert.match(checkMap({ entries: [{ ...OWED, owed: "" }] }, read)[0], /must say in "owed"/);
});

test("danger local warns on base..head commits only and fails on a broken map", (t) => {
  const dir = tempDir(fileEnd, "tla-tie-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, encoding: "utf8" });
  const write = (file, text) => { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); };
  // danger leaves danger-results-*.json in TMPDIR; a scratch dir keeps them out of the suite's leak check.
  const scratch = path.join(dir, ".tmp");
  mkdirSync(scratch);
  const danger = () => spawnSync(path.join(ROOT, "node_modules", ".bin", "danger"), ["local", "--base", "main", "--text-only", "--failOnErrors"], { cwd: dir, encoding: "utf8", env: { ...process.env, TMPDIR: scratch } });
  git("init", "-q", "-b", "main");
  for (const file of ["dangerfile.ts", "tools/tla-tie.mjs"]) write(file, readFileSync(path.join(ROOT, file), "utf8"));
  symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
  write(".gitignore", "node_modules\n");
  write("spec/tla/MAP.json", JSON.stringify(BASE));
  write("spec/tla/Lock.tla", "CONSTANTS\n  Fix\n\nVARIABLES x\n");
  write("spec/tla/Lock.cfg", "CONSTANTS\n  Fix = TRUE\n");
  write("lib/lock.ts", "1\n");
  git("add", "-A"); git("commit", "-q", "-m", "chore: base");
  git("checkout", "-q", "-b", "work");
  write("lib/lock.ts", "2\n");
  git("commit", "-q", "-am", "fix(lock): race");
  // main moves on, so a base...head range would list its commit too.
  git("checkout", "-q", "main"); write("other.txt", "x\n"); git("add", "-A"); git("commit", "-q", "-m", "fix(other): on main only"); git("checkout", "-q", "work");
  const warned = danger();
  assert.equal(warned.status, 0, warned.stdout + warned.stderr);
  assert.match(warned.stdout, /spec\/tla\/Lock\.tla did not/);
  assert.match(warned.stdout, /"fix\(lock\): race" changes lib\/lock\.ts and adds no switch/);
  assert.doesNotMatch(warned.stdout, /on main only/);
  write("spec/tla/MAP.json", JSON.stringify({ entries: [{ ...SPEC, switches: ["Missing"] }] }));
  git("commit", "-q", "-am", "chore: break the map");
  const failed = danger();
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /switch Missing is not a CONSTANT/);
});
