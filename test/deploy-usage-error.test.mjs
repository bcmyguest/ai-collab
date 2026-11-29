// A typo in a deploy flag must say what is wrong, not only print the usage (as send does in lib/cli.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { deploy } from "../lib/land-cli.ts";

function writers() {
  const out = [], err = [];
  return { out, err, io: { out: { write: (m) => { out.push(m); } }, err: { write: (m) => { err.push(m); } } } };
}

const never = async () => { throw new Error("must not run a command"); };

test("deploy prints the parseArgs message before the usage on an unknown option", async () => {
  const { out, err, io } = writers();
  assert.equal(await deploy(["--forse"], { env: {}, run: never, ...io }), 1);
  assert.match(err[0], /^ai-collab: deploy: Unknown option '--forse'/);
  assert.match(err[1], /^Usage: ai-collab deploy/);
  assert.deepEqual(out, []);
});

test("deploy prints the parseArgs message for a missing option value", async () => {
  const { out, err, io } = writers();
  assert.equal(await deploy(["--from"], { env: {}, run: never, ...io }), 1);
  assert.match(err[0], /^ai-collab: deploy: Option '--from <value>' argument missing/);
  assert.match(err[1], /^Usage: ai-collab deploy/);
  assert.deepEqual(out, []);
});

test("deploy prints only the usage for a flag combination it rejects", async () => {
  const { out, err, io } = writers();
  assert.equal(await deploy(["--main", "--from", "feat/x"], { env: {}, run: never, ...io }), 1);
  assert.equal(err.length, 1);
  assert.match(err[0], /^Usage: ai-collab deploy/);
  assert.deepEqual(out, []);
});
