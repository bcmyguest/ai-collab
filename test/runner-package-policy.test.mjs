// Runner sandboxes may pull packages from common registries (builderPolicy packages); builders and the default stay narrow.
import assert from "node:assert/strict";
import { test } from "node:test";
import { builderPolicy, PACKAGE_BINARIES, PACKAGE_HOSTS } from "../lib/builder/policy.ts";
import { opencodePolicy } from "../runner/adapters/opencode-sandbox.ts";
import { piPolicy } from "../runner/adapters/pi-sandbox.ts";
import { cursorPolicy } from "../runner/adapters/cursor.mjs";

const NODE = "/sandbox/tools/node/bin/node";

test("the default builder policy has no package rule", () => {
  const policy = builderPolicy({ harness: "codex", binaries: ["/sandbox/codex/r/bin/codex"], ntfyBinaries: [NODE], userHosts: [] });
  assert.equal(policy.network_policies.packages, undefined);
  assert.equal(policy.network_policies.personal, undefined);
});

test("packages: true adds an HTTPS rule to each registry for the install binaries only", () => {
  const policy = builderPolicy({ harness: "codex", binaries: [], packages: true, userHosts: [] });
  const rule = policy.network_policies.packages;
  assert.equal(rule.name, "packages");
  assert.deepEqual(rule.endpoints.map((e) => e.host), PACKAGE_HOSTS);
  assert.ok(rule.endpoints.every((e) => e.port === 443 && e.protocol === "rest" && e.access === "full"));
  assert.deepEqual(rule.binaries, PACKAGE_BINARIES.map((path) => ({ path })));
  for (const host of ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "index.crates.io", "proxy.golang.org", "repo.maven.apache.org"]) {
    assert.ok(rule.endpoints.some((e) => e.host === host), host);
  }
});

test("the package rule keeps the harness's own rules unchanged", () => {
  const plain = builderPolicy({ harness: "cursor", binaries: ["/sandbox/agent/x/cursor-agent"], ntfyBinaries: [NODE], userHosts: [] });
  const packaged = builderPolicy({ harness: "cursor", binaries: ["/sandbox/agent/x/cursor-agent"], ntfyBinaries: [NODE], packages: true, userHosts: [] });
  const { packages, ...rest } = packaged.network_policies;
  assert.ok(packages);
  assert.deepEqual(rest, plain.network_policies);
});

test("runner sandboxes get the package rule: opencode, pi and cursor", () => {
  assert.ok(opencodePolicy([]).network_policies.packages);
  assert.ok(piPolicy({ ports: [], hosts: [] }).network_policies.packages);
  assert.ok(cursorPolicy("/nonexistent/tree").network_policies.packages);
});
