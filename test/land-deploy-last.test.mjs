// deploy-last.json survives a crash mid-write: the write is atomic, and a half-written file reads back as null.
import assert from "node:assert/strict";
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLastDeploy, writeLastDeploy } from "../lib/land.ts";
import { deploy } from "../lib/land-cli.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

// The host git/npm/systemd answers, trimmed to the --if-moved path that deploys.
function hostRun() {
  let current = OLD;
  return async (file, argv) => {
    if (file === "systemd-run" || file === "npm") return ok();
    if (argv[0] === "symbolic-ref") return ok("main\n");
    if (argv[0] === "status") return ok("");
    if (argv[0] === "pull") { current = NEW; return ok(); }
    if (argv[0] === "rev-parse" && argv[1] === "HEAD") return ok(`${current}\n`);
    if (argv[0] === "rev-parse") return ok(`${NEW}\n`);
    return ok();
  };
}

// Runs fn with process.stderr.write captured; returns its value and the captured chunks.
async function captureStderr(fn) {
  const original = process.stderr.write.bind(process.stderr);
  const warnings = [];
  process.stderr.write = (chunk) => { warnings.push(String(chunk)); return true; };
  try {
    return { value: await fn(), warnings };
  } finally {
    process.stderr.write = original;
  }
}

test("readLastDeploy returns null and warns once when the file holds invalid JSON", async (t) => {
  const stateDir = tempDir(t, "deploy-last-");
  writeFileSync(join(stateDir, "deploy-last.json"), '{"status":"deployed","li');
  const { value, warnings } = await captureStderr(() => readLastDeploy({ AI_COLLAB_STATE_DIR: stateDir }));
  assert.equal(value, null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /deploy-last\.json/);
  assert.match(warnings[0], /\n$/);
});

test("writeLastDeploy replaces the file in one step, so a reader never sees a half write", (t) => {
  const stateDir = tempDir(t, "deploy-last-");
  const env = { AI_COLLAB_STATE_DIR: stateDir };
  writeLastDeploy(env, { status: "deployed", line: "first" });
  // A read-only file stops an in-place write but not a temp-file-and-rename: the record is replaced whole.
  chmodSync(join(stateDir, "deploy-last.json"), 0o444);
  writeLastDeploy(env, { status: "deployed", line: "second" });
  assert.equal(readLastDeploy(env).line, "second");
  assert.deepEqual(readdirSync(stateDir), ["deploy-last.json"]);
});

test("deploy --if-moved proceeds when deploy-last.json holds invalid JSON", async (t) => {
  const stateDir = tempDir(t, "deploy-last-");
  writeFileSync(join(stateDir, "deploy-last.json"), '{"status":"deployed","li');
  let output = "";
  const { value, warnings } = await captureStderr(() => deploy(["--if-moved"], {
    env: { AI_COLLAB_STATE_DIR: stateDir }, run: hostRun(), hostCheckout: "/host", npm: ["npm"],
    out: { write: (m) => { output += m; } }, err: { write: () => {} }, publish: async () => {},
  }));
  assert.equal(value, 0);
  assert.equal(output, `deployed ${OLD.slice(0, 12)}..${NEW.slice(0, 12)}\n`);
  assert.ok(warnings.length >= 1);
  assert.ok(warnings.every((w) => /deploy-last\.json/.test(w)));
  // The bad file is replaced, so the next --if-moved compares against the real record.
  assert.equal(readLastDeploy({ AI_COLLAB_STATE_DIR: stateDir }).status, "deployed");
});
