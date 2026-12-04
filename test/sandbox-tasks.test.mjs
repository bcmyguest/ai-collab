import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBusServer, openMemoryStore } from "../lib/bus.ts";
import { runCli } from "../lib/cli.ts";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { OPS } from "../lib/surfaces/ops.ts";
import { addTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { busTaskCall } from "../lib/task-route.ts";
import { tempDir } from "./helpers/tmp.mjs";

const TOKEN = "tok";
const LABEL = sessionLabel("sandboxed-native");
const OTHER = sessionLabel("other-project-native");

// The host: two projects, a registered session in each, and a task store for "proj"; the bus serves its tasks.
async function hostBus(t, { tasks = true } = {}) {
  const root = tempDir(t, "sandbox-tasks-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), AI_COLLAB_STATE_DIR: join(root, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([
    { root: join(root, "proj"), project: "proj" }, { root: join(root, "side"), project: "side" },
  ]));
  const register = (project, native) => {
    const registry = join(env.AI_COLLAB_STATE_DIR, project, "registry");
    mkdirSync(registry, { recursive: true });
    const id = `claude#${sessionLabel(native)}`;
    writeFileSync(join(registry, `${id}.json`), JSON.stringify({
      id, sessionId: native, cwd: "/sandbox", harness: "claude", event: "owned", sandbox: true, seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid),
    }));
  };
  register("proj", "sandboxed-native");
  register("side", "other-project-native");
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "alpha", title: "Alpha task", status: "open", detail: "the first" }, 1);
  addTask(doc, { id: "beta", title: "Beta task", status: "decided", priority: "P0" }, 1);
  addTask(doc, { id: "gamma", title: "Gamma", status: "done" }, 1);
  const store = taskStoreFile("proj", env);
  writeStore(store, doc);
  const bus = createBusServer({ store: openMemoryStore(), token: TOKEN, ...(tasks ? { tasks: { env } } : {}) });
  const url = await bus.listen();
  t.after(() => bus.close());
  return { url, env, root, store, tasks: () => createFileBackend(store) };
}

const post = (url, op, body, token = TOKEN) => fetch(`${url}/tasks/${op}`, {
  method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
});
const caller = (url, extra = {}) => ({ url, token: TOKEN, project: "proj", peer: "claude", ...extra });

test("the bus task routes need the bus token, a served project and a registered session of that project", async (t) => {
  const { url } = await hostBus(t);
  assert.equal((await post(url, "list", { project: "proj", peer: "claude", args: { session: LABEL } }, "")).status, 401);
  const refused = async (body, status, pattern) => {
    const res = await post(url, "list", body);
    assert.equal(res.status, status);
    assert.match((await res.json()).error, pattern);
  };
  await refused({ project: "proj", peer: "claude", args: { session: "0000000000000000" } }, 403, /claude#0000000000000000 is not registered in project proj/);
  await refused({ project: "proj", peer: "codex", args: { session: LABEL } }, 403, /not registered/);
  // A session registered in another project cannot read or write this one.
  await refused({ project: "proj", peer: "claude", args: { session: OTHER } }, 403, /not registered in project proj/);
  await refused({ project: "nope", peer: "claude", args: { session: LABEL } }, 404, /no project nope/);
  await refused({ project: "../etc", peer: "claude", args: { session: LABEL } }, 400, /invalid project/);
  await refused({ project: "proj", peer: "claude", args: {} }, 400, /args.session is required/);
  await refused({ project: "proj", peer: "claude", args: { session: LABEL, status: "nope" } }, 400, /args.status must be one of/);
  await refused({ project: "proj", peer: "claude", args: { session: LABEL, path: "/etc" } }, 400, /args.path is not a known argument/);
  assert.equal((await fetch(`${url}/tasks/list`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 405);
  assert.equal((await post(url, "remove", { project: "proj", peer: "claude", args: { session: LABEL } })).status, 404);
  const other = await busTaskCall(caller(url, { project: "side" }), "list", { session: OTHER });
  assert.deepEqual(other.tasks, [], "each project reads its own store");
});

test("a bus without a task host answers 404", async (t) => {
  const { url } = await hostBus(t, { tasks: false });
  await assert.rejects(busTaskCall(caller(url), "list", { session: LABEL }), /serves no task store/);
});

test("list on the bus takes task_list's arguments", async (t) => {
  const { url } = await hostBus(t);
  const ids = async (args) => (await busTaskCall(caller(url), "list", { session: LABEL, ...args })).tasks.map((task) => task.id);
  assert.deepEqual(await ids({}), ["beta", "alpha"]);
  assert.deepEqual(await ids({ include_done: true }), ["beta", "alpha", "gamma"]);
  assert.deepEqual(await ids({ status: "done" }), ["gamma"]);
  assert.deepEqual(await ids({ query: "first" }), ["alpha"]);
  const limited = await busTaskCall(caller(url), "list", { session: LABEL, limit: 1 });
  assert.deepEqual([limited.tasks.length, limited.total], [1, 2]);
  const [full] = (await busTaskCall(caller(url), "list", { session: LABEL, ids: ["alpha"] })).tasks;
  assert.equal(full.detail, "the first");
});

test("update on the bus validates like task_update and writes the host store as the caller", async (t) => {
  const { url, tasks } = await hostBus(t);
  const me = `claude#${LABEL}`;
  const updated = await busTaskCall(caller(url), "update", { session: LABEL, id: "alpha", status: "building", owner: me, progress: "z".repeat(600) });
  assert.equal(updated.task.status, "building");
  assert.match(updated.notes[0], /clipped to 500 characters/);
  const stored = tasks().get("alpha");
  assert.equal(stored.owner, me);
  assert.equal(stored.progress.at(-1).by, me, "the bus stamps the caller's address");

  await assert.rejects(busTaskCall(caller(url), "update", { session: LABEL, id: "alpha", block_on: "missing-task" }), /not a task/);
  await assert.rejects(busTaskCall(caller(url), "update", { session: LABEL, id: "alpha", options: ["a"] }), /options need ask/);
  await assert.rejects(busTaskCall(caller(url), "update", { session: LABEL, id: "alpha", title: "" }), /args.title is shorter than 1/);
  // A blank note fails the whole update, so the status change is not written either.
  await assert.rejects(busTaskCall(caller(url), "update", { session: LABEL, id: "alpha", status: "done", progress: "   " }));
  assert.equal(tasks().get("alpha").status, "building");
  assert.equal(tasks().get("alpha").blockers.length, 0);

  const asked = await busTaskCall(caller(url), "update", { session: LABEL, id: "beta", ask: "Ship it?", options: ["yes", "no"] });
  assert.equal(asked.task.question.by, me);
});

test("add and owner progress on the bus", async (t) => {
  const { url, tasks } = await hostBus(t);
  const added = await busTaskCall(caller(url), "add", { session: LABEL, title: "From the sandbox", priority: "P1" });
  assert.equal(tasks().get(added.task.id).priority, "P1");
  assert.deepEqual(await busTaskCall(caller(url), "progress", { session: LABEL, text: "nothing owned" }), { owned: 0, recorded: 0 });
  await busTaskCall(caller(url), "update", { session: LABEL, id: "beta", status: "building", owner: `claude#${LABEL}` });
  assert.deepEqual(await busTaskCall(caller(url), "progress", { session: LABEL, text: "halfway" }), { owned: 1, recorded: 1 });
  assert.equal(tasks().get("beta").progress.at(-1).text, "halfway");
});

test("task_list and task_update go to the bus in a sandbox and to the local store on the host", async (t) => {
  const { url, tasks } = await hostBus(t);
  const sandbox = tempDir(t, "sandbox-home-");
  const local = { HOME: sandbox, XDG_DATA_HOME: join(sandbox, "data"), XDG_CONFIG_HOME: join(sandbox, "config") };
  const cfg = { url, token: TOKEN, project: "proj", peer: "claude", session: LABEL, stateDir: join(sandbox, "state"), peers: [] };
  const list = OPS.find((op) => op.name === "task_list");
  const update = OPS.find((op) => op.name === "task_update");
  const sandboxed = { ...local, OPENSHELL_SANDBOX: "1" };
  assert.deepEqual((await list.handler({ session: LABEL }, { cfg, env: sandboxed })).tasks.map((task) => task.id), ["beta", "alpha"]);
  await update.handler({ session: LABEL, id: "alpha", status: "decided" }, { cfg, env: sandboxed });
  assert.equal(tasks().get("alpha").status, "decided");
  assert.deepEqual((await list.handler({ session: LABEL }, { cfg, env: local })).tasks, [], "the host path reads its own store, empty here");
  assert.equal(existsSync(taskStoreFile("proj", local)), false);
});

test("the task CLI in a sandbox writes the host store through the bus and refuses host-only commands", async (t) => {
  const { url, tasks } = await hostBus(t);
  const sandbox = tempDir(t, "sandbox-cli-");
  const env = {
    HOME: sandbox, XDG_DATA_HOME: join(sandbox, "data"), XDG_CONFIG_HOME: join(sandbox, "config"), AI_COLLAB_STATE_DIR: join(sandbox, "state"),
    OPENSHELL_SANDBOX: "1", AI_COLLAB_URL: url, AI_COLLAB_TOKEN: TOKEN, AI_COLLAB_PROJECT: "proj", AI_COLLAB_PEER: "claude", AI_COLLAB_SESSION: LABEL,
    AI_COLLAB_DIRECT_READS: "1",
  };
  const run = async (...argv) => {
    let out = "";
    let err = "";
    const code = await runCli(argv, { env, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, agent: true });
    return { code, out, err };
  };
  assert.equal((await run("task", "set", "alpha", "status=blocked")).code, 0);
  assert.equal(tasks().get("alpha").status, "blocked");
  assert.equal((await run("task", "progress", "alpha", "waiting", "on", "beta")).code, 0);
  assert.equal(tasks().get("alpha").progress.at(-1).by, `claude#${LABEL}`);
  assert.equal((await run("task", "block", "alpha", "beta")).code, 0);
  assert.deepEqual(tasks().get("alpha").blockers, ["beta"]);
  assert.equal((await run("task", "ask", "alpha", "Which?", "--option", "a")).code, 0);
  assert.deepEqual(tasks().get("alpha").question.options, ["a"]);
  assert.equal((await run("task", "ask", "alpha", "--clear")).code, 0);
  assert.equal(tasks().get("alpha").question, undefined);
  const added = await run("task", "add", "New", "work", "--priority", "P3");
  assert.equal(added.code, 0);
  assert.equal(tasks().get(added.out.trim()).title, "New work");
  assert.match((await run("task", "list")).out, /^beta\tdecided\tP0\t/m);
  assert.match((await run("task", "show", "alpha")).out, /"blockers": \[\n\s+"beta"/);
  const missing = await run("task", "set", "nope", "status=done");
  assert.equal(missing.code, 1);
  assert.match(missing.err, /nope/);
  const removed = await run("task", "remove", "gamma");
  assert.equal(removed.code, 1);
  assert.match(removed.err, /runs on the host only/);
  assert.equal(tasks().get("gamma").status, "done");
  assert.equal(existsSync(taskStoreFile("proj", env)), false, "nothing lands in the sandbox's own store");
});

test("a sandboxed MCP server with its own HOME sees and changes the host store through the bus", { timeout: 20000 }, async (t) => {
  const { url, tasks } = await hostBus(t);
  const sandbox = tempDir(t, "sandbox-mcp-");
  mkdirSync(join(sandbox, "config", "ai-collab"), { recursive: true });
  mkdirSync(join(sandbox, "repo"));
  writeFileSync(join(sandbox, "config", "ai-collab", "projects.json"), JSON.stringify([{ root: join(sandbox, "repo"), project: "proj", url, peers: "claude" }]));
  const env = {
    PATH: process.env.PATH, HOME: sandbox, XDG_CONFIG_HOME: join(sandbox, "config"), XDG_DATA_HOME: join(sandbox, "data"), AI_COLLAB_STATE_DIR: join(sandbox, "state"),
    OPENSHELL_SANDBOX: "1", AI_COLLAB_URL: url, AI_COLLAB_TOKEN: TOKEN, AI_COLLAB_PROJECT: "proj", AI_COLLAB_PEER: "claude", AI_COLLAB_TIMEOUT_MS: "2000",
  };
  const script = fileURLToPath(new URL("../scripts/ai-collab-mcp.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, "claude"], { env, cwd: join(sandbox, "repo"), stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let rpcId = 0;
  async function call(name, args) {
    const id = ++rpcId;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n");
    return JSON.parse((await output.next()).value).result;
  }
  const json = (result) => JSON.parse(result.content[0].text);

  assert.deepEqual(json(await call("task_list", { session: LABEL, include_done: true })).tasks.map((task) => task.id), ["beta", "alpha", "gamma"]);
  const updated = json(await call("task_update", { session: LABEL, id: "beta", status: "building", owner: `claude#${LABEL}`, progress: "claimed" }));
  assert.equal(updated.task.status, "building");
  assert.equal(tasks().get("beta").owner, `claude#${LABEL}`);
  const refused = await call("task_update", { session: LABEL, id: "beta", block_on: "missing-task" });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not a task/);

  const posted = json(await call("send_to_all", { session: LABEL, body: "tests written", progress: true }));
  assert.equal(posted.sent, true);
  assert.equal(posted.notes, undefined);
  assert.equal(tasks().get("beta").progress.at(-1).text, "tests written");
  assert.equal(existsSync(taskStoreFile("proj", env)), false, "the sandbox's own store stays untouched");
});
