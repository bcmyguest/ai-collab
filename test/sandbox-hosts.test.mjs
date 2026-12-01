// Personal sandbox web hosts: file read/write and the personal policy rule; regenerating policy never writes the file.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { builderPolicy, PACKAGE_BINARIES } from "../lib/builder/policy.ts";
import {
  addSandboxHosts,
  formatHostSpec,
  parseHostSpec,
  readSandboxHosts,
  removeSandboxHosts,
  sandboxHostsPath,
  writeSandboxHosts,
} from "../lib/sandbox-hosts.ts";
import { sandboxHostsCli } from "../lib/sandbox-hosts-cli.ts";

const tempHomes = [];
after(() => { for (const dir of tempHomes) rmSync(dir, { recursive: true, force: true }); });

function tempEnv() {
  const home = mkdtempSync(path.join(tmpdir(), "aic-hosts-"));
  tempHomes.push(home);
  mkdirSync(path.join(home, ".config", "ai-collab"), { recursive: true, mode: 0o700 });
  return { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") };
}

test("parseHostSpec accepts host and host:port", () => {
  assert.deepEqual(parseHostSpec("docs.example.com"), { host: "docs.example.com", port: 443 });
  assert.deepEqual(parseHostSpec("API.Example.COM:8443"), { host: "api.example.com", port: 8443 });
  assert.deepEqual(parseHostSpec("localhost"), { host: "localhost", port: 443 });
  assert.match(parseHostSpec("https://docs.example.com").error, /not a host/);
  assert.match(parseHostSpec("docs.example.com/path").error, /not a host/);
  assert.match(parseHostSpec("docs.example.com:99999").error, /invalid port/);
});

test("readSandboxHosts returns [] when the file is missing and never creates it", () => {
  const env = tempEnv();
  assert.deepEqual(readSandboxHosts(env), []);
  try {
    readFileSync(sandboxHostsPath(env));
    assert.fail("file should not exist");
  } catch (e) {
    assert.equal(e.code, "ENOENT");
  }
});

test("add and remove round-trip through the JSON file without wiping other hosts", () => {
  const env = tempEnv();
  writeSandboxHosts([{ host: "keep.example.com", port: 443 }], env);
  const added = addSandboxHosts(["docs.example.com", "api.example.com:8443", "docs.example.com"], env);
  assert.ok(!("error" in added));
  assert.deepEqual(added.added.map(formatHostSpec), ["api.example.com:8443", "docs.example.com"]);
  assert.deepEqual(added.hosts.map(formatHostSpec), ["api.example.com:8443", "docs.example.com", "keep.example.com"]);
  const file = JSON.parse(readFileSync(sandboxHostsPath(env), "utf8"));
  assert.deepEqual(file.hosts, ["api.example.com:8443", "docs.example.com", "keep.example.com"]);

  const removed = removeSandboxHosts(["docs.example.com"], env);
  assert.ok(!("error" in removed));
  assert.deepEqual(removed.removed.map(formatHostSpec), ["docs.example.com"]);
  assert.deepEqual(readSandboxHosts(env).map(formatHostSpec), ["api.example.com:8443", "keep.example.com"]);
});

test("builderPolicy merges personal hosts and does not write the hosts file", () => {
  const env = tempEnv();
  const file = sandboxHostsPath(env);
  writeFileSync(file, `${JSON.stringify({ hosts: ["docs.example.com", "api.example.com:8443"] }, null, 2)}\n`);
  const before = readFileSync(file, "utf8");
  const policy = builderPolicy({
    harness: "codex",
    binaries: ["/sandbox/codex/bin/codex"],
    ntfyBinaries: ["/sandbox/tools/node/bin/node"],
    userHosts: readSandboxHosts(env),
  });
  const rule = policy.network_policies.personal;
  assert.equal(rule.name, "personal");
  assert.deepEqual(rule.endpoints.map((e) => `${e.host}:${e.port}`), ["api.example.com:8443", "docs.example.com:443"]);
  assert.ok(rule.endpoints.every((e) => e.allow_encoded_slash === true && e.protocol === "rest"));
  assert.ok(rule.binaries.some((b) => b.path === "/sandbox/codex/bin/codex"));
  for (const path of PACKAGE_BINARIES) assert.ok(rule.binaries.some((b) => b.path === path), path);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal(builderPolicy({ harness: "codex", binaries: [], userHosts: [] }).network_policies.personal, undefined);
});

test("sandbox-hosts CLI list/add/remove", () => {
  const env = tempEnv();
  const out = { buf: "", write(s) { this.buf += s; } };
  const err = { buf: "", write(s) { this.buf += s; } };
  assert.equal(sandboxHostsCli(["list"], { env, out, err }), 0);
  assert.match(out.buf, /no personal sandbox hosts/);
  out.buf = "";
  assert.equal(sandboxHostsCli(["add", "docs.example.com", "api.example.com:8443"], { env, out, err }), 0);
  assert.match(out.buf, /added/);
  out.buf = "";
  assert.equal(sandboxHostsCli(["list"], { env, out, err }), 0);
  assert.equal(out.buf.trim(), "api.example.com:8443\ndocs.example.com");
  out.buf = "";
  assert.equal(sandboxHostsCli(["remove", "docs.example.com"], { env, out, err }), 0);
  assert.match(out.buf, /removed docs\.example\.com/);
  assert.deepEqual(readSandboxHosts(env).map(formatHostSpec), ["api.example.com:8443"]);
  assert.equal(err.buf, "");
});
