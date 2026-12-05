// The scheduled disk guard prunes docker's build cache and old unused images when the disk is low, and says what that reclaimed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DOCKER_PRUNES, diskCli, dockerPrune, guardDisk, reclaimedBytes } from "../lib/disk-guard.ts";
import { tempDir } from "./helpers/tmp.mjs";

const GB = 1e9;
const CFG = { project: "demo", url: "http://127.0.0.1:1", token: "", peer: "op", stateDir: "" };

function home(t, defaults = { diskMinFreeGB: 50 }) {
  const dir = tempDir(t, "disk-prune-");
  mkdirSync(path.join(dir, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(dir, ".config", "temmo", "defaults.json"), JSON.stringify(defaults));
  return { HOME: dir, XDG_CONFIG_HOME: path.join(dir, ".config"), TEMMO_STATE_DIR: path.join(dir, "state"), PATH: process.env.PATH };
}

// A docker on PATH that logs its argv and prints what the real prune commands print.
function fakeDocker(t) {
  const dir = tempDir(t, "disk-docker-");
  const log = path.join(dir, "docker.log");
  writeFileSync(path.join(dir, "docker"), `#!/bin/sh
echo "$*" >> "${log}"
case "$1" in
  builder) printf 'ID\\tRECLAIMABLE\\tSIZE\\nabc\\ttrue\\t1GB\\nTotal:\\t54.2GB\\n' ;;
  image) printf 'Deleted Images:\\ndeleted: sha256:abc\\n\\nTotal reclaimed space: 41GB\\n' ;;
esac
`, { mode: 0o755 });
  return { dir, calls: () => readFileSync(log, "utf8").trim().split("\n") };
}

test("prune summaries parse to bytes", () => {
  assert.equal(reclaimedBytes("ID\tRECLAIMABLE\nTotal:\t54.2GB\n"), 54.2e9);
  assert.equal(reclaimedBytes("Deleted Images:\n\nTotal reclaimed space: 41GB\n"), 41e9);
  assert.equal(reclaimedBytes("Total reclaimed space: 0B"), 0);
  assert.equal(reclaimedBytes("nothing"), 0);
});

test("dockerPrune runs the build cache prune and the 24h unused image prune and totals what docker reclaimed", async (t) => {
  const docker = fakeDocker(t);
  const out = await dockerPrune({ ...process.env, PATH: `${docker.dir}:${process.env.PATH}` });
  assert.deepEqual(docker.calls(), ["builder prune -f", "image prune -af --filter until=24h"]);
  assert.deepEqual(DOCKER_PRUNES.map((a) => a.join(" ")), docker.calls());
  assert.equal(out.reclaimedBytes, 95.2e9);
  assert.deepEqual(out.steps.map((s) => s.bytes), [54.2e9, 41e9]);
});

test("a low disk the prune recovers is reported with what it reclaimed, not alerted", async (t) => {
  const env = home(t);
  let free = 10 * GB;
  const sent = [];
  const result = await guardDisk({
    env, cfg: CFG, use: (p) => ({ path: p, freeBytes: free, totalBytes: 900 * GB }), scan: async () => [],
    send: async (_cfg, _topic, message, opts) => { sent.push({ message, ...opts }); return true; },
    prune: async () => { free = 105 * GB; return { reclaimedBytes: 95.2e9, steps: [{ command: "docker builder prune -f", bytes: 54.2e9 }, { command: "docker image prune -af --filter until=24h", bytes: 41e9 }] }; },
  });
  assert.equal(result.status, "pruned");
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /Disk pruned: 95\.2 GB reclaimed/);
  assert.match(sent[0].message, /reclaimed 95\.2 GB, free 10\.0 GB -> 105\.0 GB/);
  assert.match(sent[0].message, /docker builder prune -f: 54\.2 GB/);
});

test("a disk still low after the prune alerts with the prune report and the remaining options", async (t) => {
  const env = home(t);
  let free = 10 * GB;
  const sent = [];
  const check = () => guardDisk({
    env, cfg: CFG, use: (p) => ({ path: p, freeBytes: free, totalBytes: 900 * GB }),
    scan: async () => [{ kind: "worktrees", label: "stale worktrees", bytes: 30 * GB, command: "temmo prune --apply" }],
    send: async (_cfg, _topic, message) => { sent.push(message); return true; },
    prune: async () => { free = 20 * GB; return { reclaimedBytes: 10 * GB, steps: [{ command: "docker builder prune -f", bytes: 10 * GB }, { command: "docker image prune -af --filter until=24h", bytes: 0, error: "Cannot connect to the Docker daemon" }] }; },
  });
  const result = await check();
  assert.equal(result.status, "alerted");
  assert.match(sent[0], /Disk low: 20\.0 GB free/);
  assert.match(sent[0], /reclaimed 10\.0 GB/);
  assert.match(sent[0], /image prune -af --filter until=24h: failed: Cannot connect/);
  assert.match(sent[0], /Nothing else was deleted\. Pick an option/);
  assert.equal((await check()).status, "quiet");
  assert.equal(sent.length, 1);
});

test("temmo disk prunes on a low disk unless defaults.json turns diskAutoPrune off", async (t) => {
  const io = (env) => ({ env, out: { write: () => {} }, err: { write: () => {} } });
  const runs = [];
  const prune = async () => { runs.push(1); return { reclaimedBytes: 0, steps: [] }; };
  // Free space on a real filesystem is far below a 10^9 GB threshold.
  await diskCli(["--json"], { ...io(home(t, { diskMinFreeGB: 1e9 })), prune });
  assert.equal(runs.length, 1);
  await diskCli(["--json"], { ...io(home(t, { diskMinFreeGB: 1e9, diskAutoPrune: false })), prune });
  assert.equal(runs.length, 1);
  await diskCli(["--json"], { ...io(home(t, { diskMinFreeGB: 0.000001 })), prune });
  assert.equal(runs.length, 1, "a disk above the threshold prunes nothing");
});
