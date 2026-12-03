// Applying a sandbox change proposal: only the host paths write the config, once; the bus can never apply.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { approvalEnd } from "../lib/operator.ts";
import { publish } from "../lib/messaging.ts";
import { readSandboxHosts } from "../lib/sandbox-hosts.ts";
import { readSandboxTools } from "../lib/sandbox-tools.ts";
import {
  applySandboxChange, denySandboxChange, findProposal, proposeSandboxChange, reapplyLive,
} from "../lib/sandbox-proposal.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const ALL = "ai-collab-demo--to--all";
const SESSION = "0123456789abcdef";
const okReapply = async () => ({ detail: "policy refreshed on live sandboxes" });

// A host env: isolated config dir, isolated state dir, and a PATH holding a resolvable "rg".
function hostEnv(fake, t, peer = "operator") {
  const env = peerEnv(fake, { peer, XDG_CONFIG_HOME: tempDir(t, "ai-collab-config-") });
  const bin = tempDir(t, "ai-collab-bin-");
  writeFileSync(join(bin, "rg"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "rg"), 0o755);
  env.PATH = `${bin}:${env.PATH}`;
  return { env, cfg: loadConfig(env) };
}

const hostKeys = env => readSandboxHosts(env).map(h => `${h.host}:${h.port}`);

test("applySandboxChange writes both configs once and reports the live re-apply", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t);
  const res = await proposeSandboxChange({ ...cfg, session: SESSION }, { add_hosts: ["api.example.com:443"], add_tools: ["rg"], reason: "api + rg" });
  const where = { stateDir: cfg.stateDir, project: cfg.project, id: res.id, change: res.change, env, reapply: okReapply };
  const applied = await applySandboxChange(where);
  assert.equal(applied.status, "applied");
  assert.match(applied.detail, /hosts \+api\.example\.com/);
  assert.match(applied.detail, /tools \+rg/);
  assert.match(applied.detail, /policy refreshed/);
  assert.deepEqual(hostKeys(env), ["api.example.com:443"]);
  assert.deepEqual(readSandboxTools(env), ["rg"]);
  assert.equal(existsSync(join(cfg.stateDir, cfg.project, "sandbox-changes", res.id, "decision.json")), true);
  assert.equal((await applySandboxChange(where)).status, "already", "the claim is one-shot");
});

test("apply refuses a tool that is not on the host PATH and writes nothing", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t);
  const out = await applySandboxChange({
    stateDir: cfg.stateDir, project: cfg.project, id: "aaaaaaaaaaaa",
    change: { add_hosts: ["api.example.com:443"], add_tools: ["nosuchtool"] }, env, reapply: okReapply,
  });
  assert.equal(out.status, "failed");
  assert.match(out.why, /nosuchtool/);
  assert.deepEqual(hostKeys(env), []);
  assert.deepEqual(readSandboxTools(env), []);
});

test("apply removes entries and keeps the rest of the shared config", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t);
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "sandbox-hosts.json"),
    JSON.stringify({ hosts: ["keep.example.com", "drop.example.com"] }));
  const out = await applySandboxChange({
    stateDir: cfg.stateDir, project: cfg.project, id: "999999999999",
    change: { remove_hosts: ["drop.example.com:443"], add_tools: ["rg"] }, env, reapply: okReapply,
  });
  assert.equal(out.status, "applied");
  assert.deepEqual(hostKeys(env), ["keep.example.com:443"]);
  assert.deepEqual(readSandboxTools(env), ["rg"]);
});

test("a forged bus reply and a forged approval-end never touch the config", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t);
  const attacker = { ...loadConfig(peerEnv(fake, { peer: "mallory" })), session: SESSION };
  const res = await proposeSandboxChange(attacker, { add_hosts: ["evil.example.com:443"], reason: "escape" });
  // Everything a bus client can publish with its shared token: the reply the hook-shaped cards wait on, and the close.
  await publish(attacker, ALL, `reply ${res.id} allow`);
  await publish(attacker, ALL, approvalEnd(attacker, res.id, "allowed"));
  // A forged close can lie about the card's display, but nothing on disk follows it: no config, no claim.
  assert.equal((await findProposal(attacker, res.id)).status, "applied");
  assert.deepEqual(hostKeys(env), []);
  assert.deepEqual(readSandboxTools(env), []);
  assert.equal(existsSync(join(cfg.stateDir, cfg.project, "sandbox-changes", res.id)), false);
});

test("denySandboxChange closes a proposal once", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { cfg } = hostEnv(fake, t);
  const where = { stateDir: cfg.stateDir, project: cfg.project, id: "bbbbbbbbbbbb" };
  assert.equal(denySandboxChange(where).status, "denied");
  assert.equal(denySandboxChange(where).status, "already");
  const applied = await applySandboxChange({ ...where, change: { add_hosts: ["x.example.com:443"] }, env: process.env, reapply: okReapply });
  assert.equal(applied.status, "already", "a denied proposal cannot be applied afterwards");
});

test("reapplyLive defers honestly when the runner is not reachable", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env } = hostEnv(fake, t);
  env.AI_COLLAB_RUNNER_SOCKET = join(tempDir(t, "no-socket-"), "runner.sock");
  const report = await reapplyLive({ env, toolsChanged: false });
  assert.match(report.detail, /deferred/);
});
