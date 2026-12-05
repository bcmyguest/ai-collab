// Bus topics, event names, sandbox labels and the run_code sandbox moved from ai-collab names to temmo ones
// (docs/rename.md): writers use the new name; readers take the old one too, and the new one wins when both exist.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { canonicalTopic, eventKind, isEvent, labelValue, topicAliases } from "../lib/names.ts";
import { broadcastTopic, inboxTopic } from "../lib/config.ts";
import { encodeEnvelope, parseWireEnvelope } from "../lib/agui.ts";
import { capCounted, ensureSandbox, listManagedSandboxes, sandboxLabels } from "../lib/sandbox.ts";
import { CODE_SANDBOX, LEGACY_CODE_SANDBOX, REMOTE_DIR, prepareSandbox } from "../lib/code-run.ts";
import { eventProblem, NOTICE } from "../runner/contract.ts";
import { openHistory } from "../web/server/history.ts";
import { readRememberedAlertLevel, rememberAlertLevel } from "../web/lib/alert-level.js";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const OPENSHELL = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "fake-openshell.mjs");
chmodSync(OPENSHELL, 0o755);

test("topics are named temmo-, and each one aliases its ai-collab- name", () => {
  assert.equal(broadcastTopic("demo"), "temmo-demo--to--all");
  assert.equal(inboxTopic("demo", "bob"), "temmo-demo--to--bob");
  assert.equal(canonicalTopic("ai-collab-demo--to--all"), "temmo-demo--to--all");
  assert.equal(canonicalTopic("temmo-demo--to--all"), "temmo-demo--to--all");
  assert.deepEqual(topicAliases("temmo-demo--status"), ["temmo-demo--status", "ai-collab-demo--status"]);
  assert.deepEqual(topicAliases("ai-collab-demo--status"), ["temmo-demo--status", "ai-collab-demo--status"]);
  assert.deepEqual(topicAliases("other"), ["other"]);
});

const lines = async (res) => (await res.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((ev) => ev.event === "message");

test("the bus reads history stored under the old topic name through the new one, in id order, named as asked", async (t) => {
  const bus = await startFakeNtfy();
  t.after(() => bus.close());
  bus.inject("ai-collab-demo--to--all", "old one");
  const fresh = await fetch(bus.url, { method: "POST", body: JSON.stringify({ topic: "temmo-demo--to--all", message: "new one" }) }).then((r) => r.json());
  assert.equal(fresh.topic, "temmo-demo--to--all");
  const read = await lines(await fetch(`${bus.url}/temmo-demo--to--all/json?poll=1`));
  assert.deepEqual(read.map((ev) => [ev.message, ev.topic]), [["old one", "temmo-demo--to--all"], ["new one", "temmo-demo--to--all"]]);
  const after = await lines(await fetch(`${bus.url}/temmo-demo--to--all/json?poll=1&since=${read[0].id}`));
  assert.deepEqual(after.map((ev) => ev.message), ["new one"], "an id cursor from the old name keeps its place");
});

test("a session started before the rename, on the old topic name, sees new posts and its posts reach new readers", async (t) => {
  const bus = await startFakeNtfy();
  t.after(() => bus.close());
  const sent = await fetch(bus.url, { method: "POST", body: JSON.stringify({ topic: "ai-collab-demo--to--bob", message: "from old code" }) }).then((r) => r.json());
  assert.equal(sent.topic, "ai-collab-demo--to--bob", "the publish answers with the name it was sent to");
  await fetch(bus.url, { method: "POST", body: JSON.stringify({ topic: "temmo-demo--to--bob", message: "from new code" }) });
  const asOld = await lines(await fetch(`${bus.url}/ai-collab-demo--to--bob/json?poll=1`));
  assert.deepEqual(asOld.map((ev) => [ev.message, ev.topic]), [["from old code", "ai-collab-demo--to--bob"], ["from new code", "ai-collab-demo--to--bob"]]);
  const asNew = await lines(await fetch(`${bus.url}/temmo-demo--to--bob/json?poll=1`));
  assert.deepEqual(asNew.map((ev) => ev.message), ["from old code", "from new code"]);
});

test("a stream on the new name backfills old-name history and gets live posts sent to either name, once each", async (t) => {
  const bus = await startFakeNtfy();
  t.after(() => bus.close());
  bus.inject("ai-collab-demo--status", "stored before");
  const ctrl = new AbortController();
  const res = await fetch(`${bus.url}/temmo-demo--status/json?since=all`, { signal: ctrl.signal });
  const seen = [];
  const reader = (async () => {
    let buf = "";
    for await (const chunk of res.body) {
      buf += Buffer.from(chunk).toString("utf8");
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const ev = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (ev.event === "message") seen.push([ev.message, ev.topic]);
        if (seen.length === 3) return;
      }
    }
  })();
  await new Promise((r) => setTimeout(r, 50));
  await fetch(bus.url, { method: "POST", body: JSON.stringify({ topic: "ai-collab-demo--status", message: "old writer" }) });
  await fetch(bus.url, { method: "POST", body: JSON.stringify({ topic: "temmo-demo--status", message: "new writer" }) });
  await reader;
  ctrl.abort();
  assert.deepEqual(seen, [["stored before", "temmo-demo--status"], ["old writer", "temmo-demo--status"], ["new writer", "temmo-demo--status"]]);
});

test("event names are temmo.<kind>; a stored ai-collab.<kind> envelope still parses", () => {
  assert.equal(eventKind("temmo.msg"), "msg");
  assert.equal(eventKind("ai-collab.msg"), "msg");
  assert.equal(eventKind("other.msg"), null);
  assert.ok(isEvent("ai-collab.notice", NOTICE));
  assert.ok(isEvent(NOTICE, "temmo.notice"));
  assert.equal(eventProblem({ type: "CUSTOM", name: "ai-collab.notice", value: "restarted" }), null);
  const wire = encodeEnvelope("status", { from: "alice", status: "busy", ts: 1 }, "agui");
  assert.match(wire, /"temmo\.status"/);
  const old = wire.replace('"temmo.status"', '"ai-collab.status"');
  assert.deepEqual(parseWireEnvelope(old), parseWireEnvelope(wire));
});

function shell() {
  const home = tempDir({ after }, "temmo-wire-shell-");
  return { PATH: process.env.PATH, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH, HOME: home, TEMMO_OPENSHELL_BIN: OPENSHELL, FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json") };
}
const shellCalls = (env) => (existsSync(env.FAKE_OPENSHELL_LOG) ? readFileSync(env.FAKE_OPENSHELL_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).join(" ")) : []);

test("ensureSandbox reuses a sandbox under its old name while no new one exists, and the new name wins when both do", async () => {
  const env = shell();
  writeFileSync(env.FAKE_OPENSHELL_STATE, JSON.stringify({ sandboxes: [{ name: "ai-collab-code", phase: "Ready" }] }));
  assert.equal(await ensureSandbox({ openshell: OPENSHELL, env, name: "temmo-code", legacyName: "ai-collab-code" }), "ai-collab-code");
  assert.ok(!shellCalls(env).some((c) => c.startsWith("sandbox create")));
  writeFileSync(env.FAKE_OPENSHELL_STATE, JSON.stringify({ sandboxes: [{ name: "ai-collab-code", phase: "Ready" }, { name: "temmo-code", phase: "Ready" }] }));
  assert.equal(await ensureSandbox({ openshell: OPENSHELL, env, name: "temmo-code", legacyName: "ai-collab-code" }), "temmo-code");
  const fresh = shell();
  assert.equal(await ensureSandbox({ openshell: OPENSHELL, env: fresh, name: "temmo-code", legacyName: "ai-collab-code" }), "temmo-code");
  assert.ok(shellCalls(fresh).some((c) => c.startsWith("sandbox create --name temmo-code")));
});

test("a broken old-name sandbox is replaced under the new name", async () => {
  const env = shell();
  writeFileSync(env.FAKE_OPENSHELL_STATE, JSON.stringify({ sandboxes: [{ name: "ai-collab-code", phase: "Error" }] }));
  assert.equal(await ensureSandbox({ openshell: OPENSHELL, env, name: "temmo-code", legacyName: "ai-collab-code", recreateBroken: true }), "temmo-code");
  assert.ok(shellCalls(env).includes("sandbox delete ai-collab-code"));
});

test("new sandboxes get temmo.* labels; cleanup and the cap still find one labelled ai-collab.*", async () => {
  assert.deepEqual(Object.keys(sandboxLabels({ project: "demo", kind: "session", owner: "o" })), ["temmo.managed", "temmo.project", "temmo.kind", "temmo.owner", "temmo.version"]);
  const old = { "ai-collab.managed": "true", "ai-collab.project": "demo", "ai-collab.kind": "session", "ai-collab.owner": "o" };
  assert.equal(labelValue(old, "owner"), "o");
  assert.equal(labelValue({ ...old, "temmo.owner": "n" }, "owner"), "n");
  assert.deepEqual(capCounted([{ name: "old-box", labels: old }, { name: "old-code", labels: { ...old, "ai-collab.kind": "code" } }]), ["old-box"]);
  const env = shell();
  writeFileSync(env.FAKE_OPENSHELL_STATE, JSON.stringify({ sandboxes: [{ name: "old-box", phase: "Ready", labels: old }] }));
  const found = await listManagedSandboxes({ openshell: OPENSHELL, env, project: "demo", kind: "session", owner: "o" });
  assert.deepEqual(found.map((s) => s.name), ["old-box"]);
});

test("run_code uses the old ai-collab-code sandbox while it is the only one, and stages its runtime under the new folder", async () => {
  assert.equal(CODE_SANDBOX, "temmo-code");
  assert.equal(REMOTE_DIR, "/sandbox/.temmo-code");
  const asked = [];
  const ran = [];
  const ensure = async (opts) => { asked.push(opts); return LEGACY_CODE_SANDBOX; };
  const run = async (bin, args) => { ran.push(args.join(" ")); return { code: 1, stdout: "", stderr: "" }; };
  const uploaded = [];
  const upload = async (opts) => { uploaded.push([opts.sandbox, opts.remote]); };
  const dir = tempDir({ after }, "temmo-wire-node-");
  const node = path.join(dir, "node");
  writeFileSync(node, "fake node");
  const ready = await prepareSandbox({ env: {}, nodePath: node, run, ensure, upload, libs: async () => [], sandbox: { openshell: "/x/openshell", name: CODE_SANDBOX, policy: "" } });
  assert.deepEqual(ready, { openshell: "/x/openshell", name: "ai-collab-code" });
  assert.equal(asked[0].legacyName, "ai-collab-code");
  assert.ok(ran[0].includes("-n ai-collab-code"));
  assert.deepEqual(uploaded, [["ai-collab-code", "/sandbox/.temmo-code"]]);
  const custom = [];
  await prepareSandbox({ env: {}, nodePath: node, run, ensure: async (opts) => { custom.push(opts); return opts.name; }, upload, libs: async () => [], sandbox: { openshell: "/x/openshell", name: "mine", policy: "" } });
  assert.equal(custom[0].legacyName, undefined, "a TEMMO_CODE_SANDBOX name has no old alias");
});

test("the UI history cache moves rows cached under an old topic to the new name once, keeping their read sequence", () => {
  const stateDir = tempDir({ after }, "temmo-wire-history-");
  const cfg = { stateDir, url: "http://127.0.0.1:1", token: "t" };
  openHistory(cfg).close();
  const dbFile = path.join(stateDir, "ui-history", readdirSync(path.join(stateDir, "ui-history")).find((name) => name.endsWith(".sqlite")));
  const db = new DatabaseSync(dbFile);
  const put = db.prepare("INSERT INTO events VALUES (?, ?, ?, ?)");
  put.run("ai-collab-demo--to--all", "1", 1, JSON.stringify({ id: "1", time: 1, topic: "ai-collab-demo--to--all", message: "old" }));
  put.run("ai-collab-demo--to--all", "2", 2, JSON.stringify({ id: "2", time: 2, topic: "ai-collab-demo--to--all", message: "both" }));
  put.run("temmo-demo--to--all", "2", 2, JSON.stringify({ id: "2", time: 2, topic: "temmo-demo--to--all", message: "both" }));
  const before = db.prepare("SELECT rowid AS r FROM events WHERE id = '1'").get().r;
  db.close();
  const history = openHistory(cfg);
  const rows = history.events("temmo-demo--to--all");
  assert.deepEqual(rows.map((row) => [row.id, row.topic, row.message]), [["1", "temmo-demo--to--all", "old"], ["2", "temmo-demo--to--all", "both"]]);
  assert.equal(rows[0].sequence, before);
  assert.deepEqual(history.events("ai-collab-demo--to--all"), []);
  history.close();
  const again = openHistory(cfg);
  assert.equal(again.events("temmo-demo--to--all").length, 2, "a second open changes nothing");
  again.close();
});

test("the browser's alert level is read from the new key, then from the key it had before the rename", () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  store.set("ai-collab.alertLevel", "questions");
  assert.equal(readRememberedAlertLevel(storage), "questions");
  rememberAlertLevel(storage, "none");
  assert.equal(store.get("temmo.alertLevel"), "none");
  assert.equal(readRememberedAlertLevel(storage), "none", "the new key wins");
});
