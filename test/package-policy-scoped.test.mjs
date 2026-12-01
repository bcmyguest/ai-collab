// The package-registry rule allows an encoded slash on every host. npm needs it for `@scope/name` (`/@scope%2fname`);
// the proxy refuses `%2F` on the other registries the same way, so PyPI and the rest of PACKAGE_HOSTS get it too.
import assert from "node:assert/strict";
import { test } from "node:test";
import { builderPolicy, PACKAGE_HOSTS } from "../lib/builder/policy.ts";

test("every package registry allows an encoded slash", () => {
  const { endpoints } = builderPolicy({ harness: "codex", binaries: [], packages: true, userHosts: [] }).network_policies.packages;
  const allowed = endpoints.filter((e) => e.allow_encoded_slash === true).map((e) => e.host);
  assert.deepEqual(allowed, PACKAGE_HOSTS);
});
