import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runCommand } from "../runner/schedules.ts";
import { tempDir } from "./helpers/tmp.mjs";

const tmp = () => tempDir({ after }, "ai-collab-killgrp-");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const node = (code, ...args) => [process.execPath, "-e", code, ...args];

async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await sleep(10);
  }
}

// A process that is gone, or a zombie waiting for its parent to reap it.
function isDead(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) === "Z";
  } catch {
    return true;
  }
}

// Signal one pid directly, ignoring a process that is already gone.
function killQuiet(pid, sig) {
  try {
    process.kill(pid, sig);
  } catch {
    // already gone
  }
}

// OpenShell sandboxes answer a group signal with EPERM; run fn under that same refusal.
async function refusingGroupSignals(fn) {
  const real = process.kill;
  process.kill = (target, sig) => {
    if (typeof target === "number" && target < 0) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    return real(target, sig);
  };
  try {
    return await fn();
  } finally {
    process.kill = real;
  }
}

test("a timeout kills every group member even when group signals are refused", async () => {
  const cwd = tmp();
  const pidFile = path.join(cwd, "pids");
  const code = `
    const { spawn } = require("child_process");
    const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    require("fs").writeFileSync(process.argv[1], process.pid + " " + grandchild.pid);
    setInterval(() => {}, 1000);`;
  try {
    const out = await refusingGroupSignals(() => runCommand(node(code, pidFile), { cwd, timeoutMs: 1000, graceMs: 200 }));
    assert.equal(out.timedOut, true);
    const [parent, grandchild] = readFileSync(pidFile, "utf8").split(" ").map(Number);
    await waitFor(() => isDead(parent) && isDead(grandchild));
  } finally {
    // Leave no fixture behind even when the kill path failed.
    if (existsSync(pidFile)) for (const pid of readFileSync(pidFile, "utf8").split(" ").map(Number)) killQuiet(pid, "SIGKILL");
  }
});

test("the SIGKILL after the grace reaches the group even when group signals are refused", async () => {
  const cwd = tmp();
  const pidFile = path.join(cwd, "pid");
  const code = `process.on('SIGTERM', () => {}); require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)`;
  try {
    const out = await refusingGroupSignals(() => runCommand(node(code, pidFile), { cwd, timeoutMs: 200, graceMs: 200 }));
    assert.equal(out.timedOut, true);
    assert.equal(out.signal, "SIGKILL");
  } finally {
    if (existsSync(pidFile)) killQuiet(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  }
});
