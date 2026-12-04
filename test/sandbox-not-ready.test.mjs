// A sandbox that refuses uploads while it comes up after a gateway restart gets the CLI once it is ready; other upload errors throw at once.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ensureSandboxBinary } from "../lib/sandbox-claims.ts";
import { whenSandboxReady } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOT_READY = "code: 'The system is not in a state required for the operation's execution', message: \"sandbox is not ready\"";

// An openshell whose first FAKE_NOT_READY uploads fail with FAKE_UPLOAD_ERROR; each upload argv is logged.
function fakeOpenshell(t, { failures, error }) {
  const dir = tempDir(t, "ai-collab-not-ready-");
  const bin = path.join(dir, "openshell");
  const log = path.join(dir, "uploads.log");
  writeFileSync(bin, `#!/bin/sh
[ "$1 $2" = "sandbox upload" ] || exit 0
echo "$*" >> "${log}"
n=$(wc -l < "${log}")
if [ "$n" -le ${failures} ]; then echo '${error.replace(/'/g, "'\\''")}' >&2; exit 1; fi
exit 0
`);
  chmodSync(bin, 0o755);
  return { bin, uploads: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}

const binaryArgs = (openshell, execs) => ({
  openshell, env: process.env, sandbox: "claude-demo", local: "/host/claude", remoteDir: "/sandbox/claude", bin: "/sandbox/claude/claude", harnessName: "claude", pollMs: 1,
  exec: async (_name, command) => { execs.push(command.join(" ")); return { code: 1, stdout: "", stderr: "" }; },
});

test("ensureSandboxBinary retries the upload while the sandbox is not ready, then installs the binary", async (t) => {
  const fake = fakeOpenshell(t, { failures: 3, error: NOT_READY });
  const execs = [];
  await ensureSandboxBinary(binaryArgs(fake.bin, execs));
  assert.equal(fake.uploads().length, 4);
  assert.deepEqual(execs, ["test -x /sandbox/claude/claude"]);
});

test("ensureSandboxBinary throws any other upload error without retrying", async (t) => {
  const fake = fakeOpenshell(t, { failures: 9, error: "permission denied" });
  await assert.rejects(ensureSandboxBinary(binaryArgs(fake.bin, [])), /openshell sandbox upload failed: permission denied/);
  assert.equal(fake.uploads().length, 1);
});

test("whenSandboxReady stops retrying at its deadline and throws the not-ready error", async () => {
  let attempts = 0;
  await assert.rejects(whenSandboxReady(async () => { attempts += 1; throw new Error(`upload failed: ${NOT_READY}`); }, { waitMs: 0, pollMs: 1 }), /sandbox is not ready/);
  assert.equal(attempts, 1);
});
