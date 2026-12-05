// A sandboxed session's self note names the owned record's address, never the label of a restart's new native id.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeAdapter } from "../runner/adapters/claude.ts";
import codexAdapter, { APP_SERVER_ARGS } from "../runner/adapters/codex.ts";
import { sessionLabel } from "../lib/config.ts";
import { permissionSettings } from "../runner/contract.ts";
import { fakeClaudeQuery } from "./helpers/fake-claude-query.mjs";
import { fileEnd, tempDir } from "./helpers/tmp.mjs";

const FAKE_CODEX = fileURLToPath(new URL("./helpers/fake-codex-app-server.mjs", import.meta.url));

// A stand-in for the project's Claude sandbox: no openshell, no staging; the adapter only needs a box to wrap.
const stubSandbox = () => ({
  openshell: "openshell",
  open: async () => ({ name: "stub-box", workdir: "/sandbox/work/repo", syncBack: async () => ({}), fetchOrigin: async () => ({}), close: async () => {} }),
  restore() {}, release: async () => true, reapplyPolicy: async () => {},
});

const ctx = () => ({ emit() {}, log() {}, signal: new AbortController().signal });
const options = { project: "demo", cwd: "/host/repo", place: "openshell", permissionMode: "full-access", permission: permissionSettings("claude", "full-access", "openshell").settings, env: {} };
const labelsIn = (text) => [...text.matchAll(/session "([a-f0-9]{16})"/g)].map((m) => m[1]);

// The text of the first user message a query received.
async function firstText(record) {
  const { value } = await record.prompt[Symbol.asyncIterator]().next();
  return value.message.content;
}

test("a sandboxed Claude open names its own label in its first prompt", async () => {
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: stubSandbox() });
  const handle = await adapter.open(options, ctx());
  await handle.send({ text: "the task" });
  assert.deepEqual(labelsIn(await firstText(fake.queries[0])), [sessionLabel(handle.nativeId)]);
});

test("a sandboxed Claude pad restart names the record's address once, never the fresh native id's label", async () => {
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: stubSandbox() });
  const label = sessionLabel("first-native-id");
  const record = { address: `claude#${label}`, label, project: "demo", cwd: "/host/repo", place: "openshell", status: "idle", nativeId: "first-native-id", permissionMode: "full-access" };
  const fresh = await adapter.restart(record, ctx(), {});
  assert.notEqual(fresh.nativeId, record.nativeId);
  // The runner's ownedSelfNote already names the record's address, so the handle adds nothing.
  await fresh.send({ text: `the task\n\n[temmo] Your address is ${record.address}; pass session "${label}" to temmo tools.` });
  const text = await firstText(fake.queries[0]);
  assert.deepEqual(labelsIn(text), [label], text);
  assert.ok(!text.includes(sessionLabel(fresh.nativeId)), "the fresh native id's label is never named");
});

test("a sandboxed Claude resume of a pad-restarted record names the record's address", async () => {
  const fake = fakeClaudeQuery();
  const adapter = createClaudeAdapter({ query: fake.query, sandbox: stubSandbox() });
  // After a pad restart the record keeps its address while its nativeId is the fresh conversation's.
  const label = sessionLabel("first-native-id");
  const record = { address: `claude#${label}`, label, project: "demo", cwd: "/host/repo", place: "openshell", status: "idle", nativeId: "fresh-native-id", permissionMode: "full-access" };
  const resumed = await adapter.resume(record, ctx(), {});
  await resumed.send({ text: "next input" });
  const text = await firstText(fake.queries[0]);
  assert.deepEqual(labelsIn(text), [label], text);
});

test("a sandboxed Codex pad restart names the record's address once, never the new thread's label", async () => {
  const log = join(tempDir(fileEnd, "temmo-codex-self-label-"), "fake.log");
  const sandbox = { ...stubSandbox(), open: async () => ({ ...(await stubSandbox().open()), argv: (args) => [process.execPath, FAKE_CODEX, ...args] }) };
  const adapter = codexAdapter({ command: { file: process.execPath, args: [FAKE_CODEX, ...APP_SERVER_ARGS], version: [FAKE_CODEX, "--version"] }, sandbox });
  try {
    const label = sessionLabel("old-thread");
    const record = { address: `codex#${label}`, label, project: "demo", cwd: "/host/repo", place: "openshell", status: "idle", nativeId: "old-thread", permissionMode: "full-access" };
    const fresh = await adapter.restart(record, ctx(), { ...process.env, FAKE_CODEX_LOG: log });
    await fresh.send({ text: `the task\n\n[temmo] Your address is ${record.address}; pass session "${label}" to temmo tools.` });
    const [turn] = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.kind === "request" && e.method === "turn/start");
    const text = turn.params.input.map((part) => part.text ?? "").join("");
    assert.deepEqual(labelsIn(text), [label], text);
  } finally {
    await adapter.shutdown();
  }
});
