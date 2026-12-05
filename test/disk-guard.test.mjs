import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { alertText, cargoOptions, diskCli, guardDisk, parseDockerSize, testDirOption } from "../lib/disk-guard.ts";
import { broadcastTopic } from "../lib/config.ts";
import { tempDir } from "./helpers/tmp.mjs";

const GB = 1e9;
const CFG = { project: "demo", url: "http://127.0.0.1:1", token: "", peer: "op", stateDir: "" };

// A temp HOME whose defaults.json sets the threshold; null leaves defaults.json out.
function home(t, defaults = { diskMinFreeGB: 50 }) {
  const dir = tempDir(t, "disk-guard-");
  if (defaults) {
    mkdirSync(path.join(dir, ".config", "temmo"), { recursive: true });
    writeFileSync(path.join(dir, ".config", "temmo", "defaults.json"), JSON.stringify(defaults));
  }
  return { HOME: dir, XDG_CONFIG_HOME: path.join(dir, ".config"), TEMMO_STATE_DIR: path.join(dir, "state"), PATH: process.env.PATH };
}

// A guard whose free space the test sets, recording each alert it sends.
function rig(env) {
  const sent = [];
  let free = 10 * GB;
  const options = [{ kind: "docker-images", label: "images", bytes: 40 * GB, command: "docker image prune -a" }];
  const check = () => guardDisk({
    env, cfg: CFG, use: (p) => ({ path: p, freeBytes: free, totalBytes: 900 * GB }), scan: async () => options,
    send: async (_cfg, topic, message, opts) => { sent.push({ topic, message, ...opts }); return true; },
  });
  return { sent, check, setFree: (gb) => { free = gb * GB; } };
}

test("the guard is off on a machine without defaults.json", async (t) => {
  const r = rig(home(t, null));
  assert.equal((await r.check()).status, "off");
  assert.equal(r.sent.length, 0);
});

test("free space above the threshold sends nothing", async (t) => {
  const r = rig(home(t));
  r.setFree(80);
  assert.equal((await r.check()).status, "ok");
  assert.equal(r.sent.length, 0);
});

test("a low disk alerts once per low spell, not on every tick", async (t) => {
  const r = rig(home(t));
  r.setFree(10);
  const first = await r.check();
  assert.equal(first.status, "alerted");
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].topic, broadcastTopic("demo"));
  assert.match(r.sent[0].message, /Disk low: 10\.0 GB free .*threshold 50\.0 GB/);
  assert.match(r.sent[0].message, /docker image prune -a/);
  for (let tick = 0; tick < 5; tick++) assert.equal((await r.check()).status, "quiet");
  r.setFree(8);
  assert.equal((await r.check()).status, "quiet");
  assert.equal(r.sent.length, 1);
});

test("free space halving since the last alert sends one more alert", async (t) => {
  const r = rig(home(t));
  r.setFree(20);
  await r.check();
  r.setFree(9);
  assert.equal((await r.check()).status, "alerted");
  assert.equal((await r.check()).status, "quiet");
  assert.equal(r.sent.length, 2);
});

test("recovering above the threshold re-arms the alert", async (t) => {
  const r = rig(home(t));
  r.setFree(10);
  await r.check();
  r.setFree(60);
  assert.equal((await r.check()).status, "ok");
  r.setFree(10);
  assert.equal((await r.check()).status, "alerted");
  assert.equal(r.sent.length, 2);
});

test("an alert the bus refused is not recorded, so the next tick tries again", async (t) => {
  const env = home(t);
  const fail = await guardDisk({ env, cfg: CFG, use: (p) => ({ path: p, freeBytes: GB, totalBytes: 900 * GB }), scan: async () => [], send: async () => { throw new Error("bus down"); } });
  assert.equal(fail.status, "unsent");
  assert.equal(fail.detail, "bus down");
  const r = rig(env);
  assert.equal((await r.check()).status, "alerted");
});

test("the alert ranks options largest first and says nothing was deleted", () => {
  const text = alertText({ path: "/home/op", freeBytes: 5 * GB, totalBytes: 900 * GB }, 50 * GB, [
    { kind: "worktrees", label: "stale worktrees", bytes: 30 * GB, command: "temmo prune --apply" },
    { kind: "test-dirs", label: "test dirs", bytes: 2 * GB, command: "rm -rf /tmp/aic-x" },
  ], "npm test");
  assert.equal(text, [
    "Disk low: 5.0 GB free on /home/op (threshold 50.0 GB), before npm test.",
    "Nothing was deleted. Pick an option, largest first:",
    "1. stale worktrees: 30.0 GB\n   temmo prune --apply",
    "2. test dirs: 2.0 GB\n   rm -rf /tmp/aic-x",
  ].join("\n"));
});

test("leftover npm test dirs are offered, a fresh one is skipped, and none is deleted", async (t) => {
  const tmp = tempDir(t, "disk-tmp-");
  const old = path.join(tmp, "aic-old");
  const fresh = path.join(tmp, "aic-fresh");
  for (const dir of [old, fresh, path.join(tmp, "other")]) mkdirSync(dir);
  writeFileSync(path.join(old, "blob"), Buffer.alloc(1_000_000, 1));
  const past = Date.now() / 1000 - 7200;
  utimesSync(old, past, past);
  const option = await testDirOption({ ...process.env, TEMMO_DISK_TMP: tmp });
  assert.equal(option.command, `rm -rf ${old}`);
  assert.ok(option.bytes >= 1_000_000);
  assert.ok(existsSync(old) && existsSync(fresh));
});

test("a worktree's cargo target is offered with cargo clean for that worktree", async (t) => {
  const dir = tempDir(t, "disk-cargo-");
  const wt = path.join(dir, "wt");
  mkdirSync(path.join(wt, "target", "debug"), { recursive: true });
  writeFileSync(path.join(wt, "Cargo.toml"), "[package]\n");
  writeFileSync(path.join(wt, "target", "debug", "bin"), Buffer.alloc(500_000, 1));
  mkdirSync(path.join(dir, "plain", "target"), { recursive: true });
  const options = await cargoOptions(process.env, [{ path: wt, main: false }, { path: path.join(dir, "plain"), main: true }]);
  assert.equal(options.length, 1);
  assert.equal(options[0].command, `cargo clean --manifest-path ${path.join(wt, "Cargo.toml")}`);
  assert.ok(options[0].bytes >= 500_000);
  assert.ok(existsSync(path.join(wt, "target", "debug", "bin")));
});

test("docker sizes parse to bytes", () => {
  assert.equal(parseDockerSize("12.5GB (40%)"), 12.5e9);
  assert.equal(parseDockerSize("512MB"), 512e6);
  assert.equal(parseDockerSize("0B"), 0);
  assert.equal(parseDockerSize("n/a"), 0);
});

test("temmo disk refuses unknown flags and reports off without defaults.json", async (t) => {
  const env = home(t, null);
  const out = []; const err = [];
  const io = { env, out: { write: (s) => out.push(s) }, err: { write: (s) => err.push(s) } };
  assert.equal(await diskCli(["--delete"], io), 2);
  assert.match(err.join(""), /usage: temmo disk/);
  assert.equal(await diskCli(["--json"], io), 0);
  assert.deepEqual(JSON.parse(out.join("")), { status: "off" });
});

test("the CLI entry point routes temmo disk", (t) => {
  const cli = path.join(import.meta.dirname, "..", "scripts", "temmo.mjs");
  const dir = tempDir(t, "disk-cli-");
  const text = execFileSync(process.execPath, [cli, "disk", "--json"], { env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: path.join(dir, ".config"), TEMMO_STATE_DIR: dir }, encoding: "utf8" });
  assert.deepEqual(JSON.parse(text), { status: "off" });
});
