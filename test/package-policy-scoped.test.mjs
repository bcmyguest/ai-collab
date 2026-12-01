// npm fetches scoped packages as /@scope%2fname, so the npm registry endpoints must allow an encoded slash.
import assert from "node:assert/strict";
import { test } from "node:test";
import { builderPolicy } from "../lib/builder/policy.ts";

test("only the npm registries allow an encoded slash", () => {
  const { endpoints } = builderPolicy({ harness: "codex", binaries: [], packages: true }).network_policies.packages;
  const allowed = endpoints.filter((e) => e.allow_encoded_slash === true).map((e) => e.host);
  assert.deepEqual(allowed, ["registry.npmjs.org", "registry.yarnpkg.com"]);
});
