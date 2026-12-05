// The OpenShell sandbox testing rule: docs/development.md holds it, AGENTS.md points to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("..", import.meta.url);
const read = (path) => readFile(fileURLToPath(new URL(path, root)), "utf8");

test("development.md has an OpenShell sandbox testing rule with the env gap", async () => {
  const doc = await read("docs/development.md");
  const start = doc.indexOf("### OpenShell sandbox testing");
  assert.notEqual(start, -1, "missing the OpenShell sandbox testing section");
  const next = doc.slice(start + 1).search(/\n##? /);
  const section = next === -1 ? doc.slice(start) : doc.slice(start, start + 1 + next);
  assert.match(section, /\*\*When\*\*/);
  assert.match(section, /\*\*then\*\*/);
  assert.match(section, /real OpenShell sandbox/);
  assert.match(section, /GIT_EXEC_PATH/);
  assert.match(section, /LD_LIBRARY_PATH/);
  assert.match(section, /before merge/);
});

test("AGENTS.md points to the OpenShell sandbox testing rule", async () => {
  const agents = await read("AGENTS.md");
  assert.match(agents, /docs\/development\.md#openshell-sandbox-testing/);
});
