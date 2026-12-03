// ai-collab sandbox: the operator's terminal mirror of the card, and the gate that keeps agents out of the decision.
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { readSandboxHosts } from "../lib/sandbox-hosts.ts";
import { sandboxCli } from "../lib/sandbox-cli.ts";
import { proposeSandboxChange } from "../lib/sandbox-proposal.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const TTY = { isTTY: true };
const reapply = async () => ({ detail: "policy refreshed on live sandboxes" });

function capture() {
  const mk = () => ({ buf: "", write(s) { this.buf += s; } });
  return { out: mk(), err: mk() };
}

// A host env with an isolated config and state dir and a resolvable "rg" on PATH.
function hostEnv(fake, t, peer = "operator") {
  const env = peerEnv(fake, { peer, XDG_CONFIG_HOME: tempDir(t, "cli-config-") });
  const bin = tempDir(t, "cli-bin-");
  writeFileSync(join(bin, "rg"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "rg"), 0o755);
  env.PATH = `${bin}:${env.PATH}`;
  return { env, cfg: loadConfig(env) };
}

const run = (argv, { env, cfg, deps, stdin }) => {
  const { out, err } = capture();
  return sandboxCli(argv, { env, cfg, out, err, ...(deps ? { deps } : {}), ...(stdin ? { stdin } : {}) })
    .then(code => ({ code, out: out.buf, err: err.buf }));
};

test("propose posts the card; pending lists it with the live diff", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t, "codex");
  const proposed = await run(["propose", "--add-host", "api.example.com:443", "--add-tool", "rg", "--reason", "api"], { env, cfg });
  assert.equal(proposed.code, 0, proposed.err);
  const id = proposed.out.match(/proposed ([a-f0-9]{12})/)[1];
  assert.match(proposed.out, /\+ api\.example\.com/);
  const listed = await run(["pending"], { env, cfg });
  assert.equal(listed.code, 0);
  assert.match(listed.out, new RegExp(id));
  assert.match(listed.out, /reason: api/);
  assert.match(listed.out, /\+ rg/);
});

test("approve applies once from an interactive terminal; deny closes the rest", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t);
  const proposer = { ...loadConfig(peerEnv(fake, { peer: "codex" })), session: "0123456789abcdef" };
  const one = await proposeSandboxChange(proposer, { add_hosts: ["api.example.com:443"], reason: "api" });
  const two = await proposeSandboxChange(proposer, { add_hosts: ["other.example.com:443"], reason: "other" });
  const first = await run(["approve", one.id], { env, cfg, deps: { reapply }, stdin: TTY });
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /applied/);
  assert.deepEqual(readSandboxHosts(env).map(h => `${h.host}:${h.port}`), ["api.example.com:443"]);
  const twice = await run(["approve", one.id], { env, cfg, deps: { reapply }, stdin: TTY });
  assert.equal(twice.code, 1);
  assert.match(twice.err, /already/);
  const denied = await run(["deny", two.id, "no"], { env, cfg, stdin: TTY });
  assert.equal(denied.code, 0, denied.err);
  assert.match(denied.out, new RegExp(`denied ${two.id}`));
  const status = await run(["status", two.id, "0"], { env, cfg });
  assert.equal(status.code, 1);
  assert.match(status.out, /denied/);
});

test("approve and deny refuse a managed agent env and a piped stdin", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t);
  const res = await proposeSandboxChange({ ...loadConfig(peerEnv(fake, { peer: "codex" })), session: "0123456789abcdef" },
    { add_hosts: ["api.example.com:443"], reason: "api" });
  const managed = { ...env, AI_COLLAB_MANAGED: "1" };
  const byAgent = await run(["approve", res.id], { env: managed, cfg, deps: { reapply }, stdin: TTY });
  assert.equal(byAgent.code, 1);
  assert.match(byAgent.err, /approve from the UI or an interactive terminal/);
  const piped = await run(["approve", res.id], { env, cfg, deps: { reapply }, stdin: { isTTY: false } });
  assert.equal(piped.code, 1);
  assert.match(piped.err, /interactive terminal/);
  const denyByAgent = await run(["deny", res.id], { env: managed, cfg, stdin: TTY });
  assert.equal(denyByAgent.code, 1);
  assert.match(denyByAgent.err, /interactive terminal/);
  assert.deepEqual(readSandboxHosts(env), [], "the refusals wrote nothing");
  // propose and pending stay open to everyone, agent env included.
  assert.equal((await run(["propose", "--add-host", "x.example.com", "--reason", "r"], { env: managed, cfg })).code, 0);
  assert.equal((await run(["pending"], { env: managed, cfg })).code, 0);
});

test("approve refuses inside a sandbox, where reading the config is the attack", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const { env, cfg } = hostEnv(fake, t);
  const inSandbox = { ...env, OPENSHELL_SANDBOX: "1" };
  const r = await run(["approve", "1234567890ab"], { env: inSandbox, cfg, deps: { reapply }, stdin: TTY });
  assert.equal(r.code, 1);
  assert.match(r.err, /not in a sandbox/);
});
