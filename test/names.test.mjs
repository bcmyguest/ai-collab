import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEnvAliases, appDir, envValue, isOwnEnvKey, productDir, renamedDirs } from "../lib/names.ts";
import { configDir, stateDir } from "../lib/config.ts";
import { taskStoreDir } from "../lib/tasks.ts";

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), "temmo-names-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("envValue reads TEMMO_<name> first and falls back to AI_COLLAB_<name>", () => {
  assert.equal(envValue({ TEMMO_PROJECT: "new", AI_COLLAB_PROJECT: "old" }, "PROJECT"), "new");
  assert.equal(envValue({ AI_COLLAB_PROJECT: "old" }, "PROJECT"), "old");
  assert.equal(envValue({}, "PROJECT"), undefined);
});

test("applyEnvAliases moves old names to new ones, keeps a set new name, and drops every old key", () => {
  const env = { AI_COLLAB_PEER: "codex", AI_COLLAB_PROJECT: "old", TEMMO_PROJECT: "new", PATH: "/bin" };
  assert.equal(applyEnvAliases(env), env);
  assert.deepEqual(env, { TEMMO_PEER: "codex", TEMMO_PROJECT: "new", PATH: "/bin" });
});

test("a child env with the new session name deleted does not get it back from an old name", () => {
  const env = applyEnvAliases({ AI_COLLAB_SESSION: "abc" });
  delete env.TEMMO_SESSION;
  assert.equal(envValue(applyEnvAliases({ ...env }), "SESSION"), undefined);
});

test("isOwnEnvKey matches both prefixes and nothing else", () => {
  assert.ok(isOwnEnvKey("TEMMO_URL"));
  assert.ok(isOwnEnvKey("AI_COLLAB_URL"));
  assert.ok(!isOwnEnvKey("TEMMOX"));
  assert.ok(!isOwnEnvKey("PATH"));
});

test("product dirs use temmo, fall back to an old ai-collab dir only while temmo is missing", (t) => {
  const base = home(t);
  assert.equal(productDir(base), join(base, "temmo"));
  mkdirSync(join(base, "ai-collab"));
  assert.equal(productDir(base), join(base, "ai-collab"));
  mkdirSync(join(base, "temmo"));
  assert.equal(productDir(base), join(base, "temmo"));
});

test("config, state and task dirs resolve through the XDG bases with the same fallback", (t) => {
  const h = home(t);
  const env = { HOME: h };
  assert.equal(configDir(env), join(h, ".config", "temmo"));
  assert.equal(stateDir(env), join(h, ".local", "state", "temmo"));
  assert.equal(taskStoreDir(env), join(h, ".local", "share", "temmo", "tasks"));
  mkdirSync(join(h, ".config", "ai-collab"), { recursive: true });
  assert.equal(configDir(env), join(h, ".config", "ai-collab"));
  assert.equal(appDir("config", { ...env, XDG_CONFIG_HOME: join(h, "xdg") }), join(h, "xdg", "temmo"));
  assert.deepEqual(renamedDirs(env).map(({ kind, from, to }) => [kind, from, to]), [
    ["config", join(h, ".config", "ai-collab"), join(h, ".config", "temmo")],
    ["state", join(h, ".local", "state", "ai-collab"), join(h, ".local", "state", "temmo")],
    ["data", join(h, ".local", "share", "ai-collab"), join(h, ".local", "share", "temmo")],
  ]);
});
