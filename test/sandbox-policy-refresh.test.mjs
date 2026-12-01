// An existing sandbox keeps the policy it was created with until something replaces it. Reuse and a runner start
// both call `policy set`, because `policy update` rejects a second rule for a host that is already listed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSandbox, harnessSandboxName } from "../lib/sandbox.ts";
import { createCliSandbox } from "../runner/adapters/cli-sandbox.ts";
import { createRunner } from "../runner/runner.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { loadConfig } from "../lib/config.ts";
import { openDurable } from "../lib/durable.ts";
import { mkdirSync } from "node:fs";
import { tempDir } from "./helpers/tmp.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);

function sandboxEnv(t) {
  const home = tempDir(t, "ai-collab-policy-refresh-");
  return {
    home,
    env: {
      PATH: process.env.PATH, HOME: home, AI_COLLAB_OPENSHELL_BIN: OPENSHELL,
      FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
    },
  };
}

const calls = (env) => readFileSync(env.FAKE_OPENSHELL_LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

test("reusing a sandbox sets the policy this process wrote", async (t) => {
  const { env } = sandboxEnv(t);
  const dir = mkdtempSync(path.join(tmpdir(), "ai-collab-policy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const policy = path.join(dir, "policy.yaml");
  writeFileSync(policy, "{\"version\":1}\n");
  await ensureSandbox({ openshell: OPENSHELL, env, name: "ai-collab-demo", policy });
  assert.equal(calls(env).some((c) => c[0] === "policy"), false, "create passes --policy and does not set it again");
  writeFileSync(policy, "{\"version\":2,\"allow_encoded_slash\":true}\n");
  writeFileSync(env.FAKE_OPENSHELL_LOG, "");
  await ensureSandbox({ openshell: OPENSHELL, env, name: "ai-collab-demo", policy });
  assert.deepEqual(calls(env).find((c) => c[0] === "policy"), ["policy", "set", "--policy", policy, "--wait", "ai-collab-demo"]);
  const saved = JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes[0].policy;
  assert.match(saved, /allow_encoded_slash/);
});

test("a runner start sets the policy on an existing project sandbox, idle or not", async (t) => {
  const { env } = sandboxEnv(t);
  const name = harnessSandboxName("claude", "demo");
  await ensureSandbox({ openshell: OPENSHELL, env, name });
  writeFileSync(env.FAKE_OPENSHELL_LOG, "");
  const sandbox = createCliSandbox({
    env, harness: "claude", label: "claude", trailer: "test",
    install: () => ({ local: "/bin/true", file: true, dir: "/sandbox/claude", bin: "/sandbox/claude/claude", binaries: ["/sandbox/claude/claude"] }),
  });
  await sandbox.reapplyPolicy(["demo"]);
  const set = calls(env).find((c) => c[0] === "policy");
  assert.equal(set?.[1], "set");
  assert.equal(set?.at(-1), name);
  const saved = JSON.parse(readFileSync(env.FAKE_OPENSHELL_STATE, "utf8")).sandboxes.find((s) => s.name === name).policy;
  assert.match(saved, /allow_encoded_slash/);
});

test("boot calls reapplyPolicy on each adapter", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const home = tempDir(t, "ai-collab-boot-policy-");
  const root = path.join(home, "demo");
  mkdirSync(root, { recursive: true });
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo" }]));
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AI_COLLAB_STATE_DIR: path.join(home, "state"),
    AI_COLLAB_URL: fake.url, AI_COLLAB_PROJECT: "demo", AI_COLLAB_PEER: "runner", AI_COLLAB_PEERS: "opencode,operator,runner", AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const adapter = createFakeAdapter({ harness: "opencode" });
  let callsN = 0;
  adapter.reapplyPolicy = async () => { callsN += 1; };
  const runner = createRunner({
    projects: [loadConfig(env, { cwd: root })], adapters: new Map([["opencode", adapter]]), durable: openDurable(":memory:"),
    env, startGapMs: 0, watch: false, startTimeoutMs: 2000, now: () => 1_800_000_000_000,
  });
  await runner.boot();
  await runner.stop();
  assert.equal(callsN, 1);
});

test("a runner start does not create a sandbox that is missing", async (t) => {
  const { env } = sandboxEnv(t);
  const sandbox = createCliSandbox({
    env, harness: "codex", label: "codex", trailer: "test",
    install: () => ({ local: "/bin/true", file: true, dir: "/sandbox/codex", bin: "/sandbox/codex/codex", binaries: ["/sandbox/codex/codex"] }),
  });
  await sandbox.reapplyPolicy(["nosuch"]);
  assert.equal(calls(env).some((c) => c[0] === "sandbox" && c[1] === "create"), false);
  assert.equal(calls(env).some((c) => c[0] === "policy"), false);
});
