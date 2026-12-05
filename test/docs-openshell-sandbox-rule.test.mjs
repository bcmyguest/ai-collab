// The OpenShell sandbox testing rule is a checked-in doc rule: development.md holds it and AGENTS.md points to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("development.md holds one OpenShell sandbox when/then rule naming the real-sandbox gate and the env gap", async () => {
  const dev = await readFile(`${root}docs/development.md`, "utf8");
  const start = dev.indexOf("### OpenShell sandbox testing");
  assert.notEqual(start, -1, "missing ### OpenShell sandbox testing section");
  const body = dev.indexOf("\n", start) + 1;
  const next = dev.slice(body).search(/^#{1,3} /m);
  const section = dev.slice(start, next === -1 ? undefined : body + next);
  const rules = section.split("\n").filter((line) => line.startsWith("- **When**"));
  assert.equal(rules.length, 1, "expected exactly one when/then rule");
  const rule = rules[0];
  assert.match(rule, /\*\*then\*\*/);
  assert.match(rule, /real OpenShell sandbox/);
  assert.match(rule, /before merge/);
  assert.match(rule, /GIT_EXEC_PATH/);
  assert.match(rule, /LD_LIBRARY_PATH/);
  assert.match(rule, /fake/);
});

test("AGENTS.md points to the OpenShell sandbox testing section", async () => {
  const agents = await readFile(`${root}AGENTS.md`, "utf8");
  assert.match(agents, /\(docs\/development\.md#openshell-sandbox-testing\)/);
});
