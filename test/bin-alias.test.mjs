import assert from "node:assert/strict";
import { test, after } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const help = (file, args = ["--help"]) => execFileSync(file, args, { cwd: root, encoding: "utf8" });

test("the package is @temmo/cli and ships ai-collab as a second bin on the same entry point", () => {
  assert.equal(pkg.name, "@temmo/cli");
  assert.deepEqual(pkg.bin, { temmo: "scripts/temmo.mjs", "ai-collab": "scripts/temmo.mjs" });
  for (const file of ["scripts/temmo", "scripts/temmo-hook", "scripts/ai-collab", "scripts/ai-collab-hook"]) assert.ok(pkg.files.includes(file), file);
});

test("ai-collab runs the temmo CLI through the npm bin link, the shell wrapper and the old script name", () => {
  const expected = help(process.execPath, ["scripts/temmo.mjs", "--help"]);
  assert.match(expected, /^usage: temmo </);
  const bin = tempDir({ after }, "temmo-bin-");
  // npm links each bin name to its target; the old name runs the same file.
  symlinkSync(path.join(root, "scripts", "temmo.mjs"), path.join(bin, "ai-collab"));
  assert.equal(help(path.join(bin, "ai-collab")), expected);
  assert.equal(help(path.join(root, "scripts", "ai-collab")), expected);
  assert.equal(help(process.execPath, ["scripts/ai-collab.mjs", "--help"]), expected);
});

test("the CLI reads AI_COLLAB_* settings when no TEMMO_* is set", () => {
  const base = { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? "", HOME: tempDir({ after }, "temmo-home-") };
  const run = (env) => spawnSync(process.execPath, ["scripts/ai-collab.mjs", "peers"], { cwd: root, env: { ...base, ...env }, encoding: "utf8" });
  const unset = run({});
  assert.match(unset.stdout + unset.stderr, /disabled: set TEMMO_PROJECT and TEMMO_PEER/);
  const old = run({ AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "alice", AI_COLLAB_PEERS: "alice,bob", AI_COLLAB_URL: "http://127.0.0.1:9", AI_COLLAB_TIMEOUT_MS: "300" });
  assert.doesNotMatch(old.stdout + old.stderr, /disabled/);
  // An invalid new name wins over a valid old one: TEMMO_* is read first.
  const both = run({ TEMMO_PEER: "ALL", AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "alice", AI_COLLAB_URL: "http://127.0.0.1:9" });
  assert.match(both.stdout + both.stderr, /TEMMO_PEER must be/);
});
