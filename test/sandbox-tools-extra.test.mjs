// sandbox-tools.json: the operator-approved extras beside the common set, and their staging.
import assert from "node:assert/strict";
import { copyFileSync, existsSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addSandboxTools, readSandboxTools, removeSandboxTools, sandboxToolsPath, stageToolchain } from "../lib/sandbox-tools.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A config dir of its own plus a PATH holding one resolvable extra, "faketool" (an ELF, so ldd reads it).
function toolEnv(t) {
  const bin = tempDir(t, "tools-bin-");
  copyFileSync("/bin/true", join(bin, "faketool"));
  return { PATH: `${bin}:${process.env.PATH}`, HOME: os.tmpdir(), XDG_CONFIG_HOME: tempDir(t, "tools-config-") };
}

test("addSandboxTools needs a resolvable name and refuses the common set", (t) => {
  const env = toolEnv(t);
  assert.match(addSandboxTools(["git"], env).error, /every sandbox/);
  assert.match(addSandboxTools(["nosuchtool"], env).error, /not an executable/);
  assert.match(addSandboxTools(["Bad Name"], env).error, /tool name/);
  assert.equal(existsSync(sandboxToolsPath(env)), false, "a refused add writes nothing");
  const added = addSandboxTools(["faketool"], env);
  assert.deepEqual(added.added, ["faketool"]);
  assert.deepEqual(readSandboxTools(env), ["faketool"]);
  assert.deepEqual(removeSandboxTools(["faketool"], env).removed, ["faketool"]);
  assert.deepEqual(readSandboxTools(env), []);
});

test("stageToolchain copies the approved extras and the key follows them", async (t) => {
  const env = toolEnv(t);
  const bare = await stageToolchain(tempDir(t, "stage-"), env, () => {});
  assert.ok(existsSync(join(bare.tools, "bin", "git")), "the common set is staged");
  assert.ok(!existsSync(join(bare.tools, "bin", "faketool")));
  addSandboxTools(["faketool"], env);
  const withExtra = await stageToolchain(tempDir(t, "stage-"), env, () => {});
  assert.ok(existsSync(join(withExtra.tools, "bin", "faketool")), "the approved extra is staged beside git");
  assert.notEqual(withExtra.key, bare.key, "the toolchain mark changes, so live sandboxes re-upload");
});
