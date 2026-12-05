import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createBusServer, openMemoryStore } from "../lib/bus.ts";
import { sessionLabel } from "../lib/config.ts";
import { busPatternCall } from "../lib/pattern-route.ts";
import { processStart } from "../lib/process.ts";
import { OPS } from "../lib/surfaces/ops.ts";
import { tempDir } from "./helpers/tmp.mjs";

const TOKEN = "tok";
const LABEL = sessionLabel("sandboxed-native");
const RUN = "abc123def";

const writeRun = (stateDir, run) => {
  const dir = join(stateDir, "runner", "pattern-runs", "proj");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${run.id}.json`), JSON.stringify(run));
};

// The host: one project, a registered sandboxed session, a run and a global pattern only the host's files hold.
async function hostBus(t, { tasks = true } = {}) {
  const root = tempDir(t, "sandbox-patterns-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), TEMMO_STATE_DIR: join(root, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "projects.json"), JSON.stringify([{ root: join(root, "proj"), project: "proj" }]));
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "patterns.json"), JSON.stringify({ hostonly: {} }));
  const registry = join(env.TEMMO_STATE_DIR, "proj", "registry");
  mkdirSync(registry, { recursive: true });
  const id = `claude#${LABEL}`;
  writeFileSync(join(registry, `${id}.json`), JSON.stringify({
    id, sessionId: "sandboxed-native", cwd: "/sandbox", harness: "claude", event: "owned", sandbox: true, seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid),
  }));
  writeRun(env.TEMMO_STATE_DIR, { id: RUN, status: "running", active: "builder", startedAt: 2 });
  // The sandbox's own state holds a stale copy of the same run.
  const sandbox = { HOME: join(root, "sandbox-home"), XDG_CONFIG_HOME: join(root, "sandbox-config"), stateDir: join(root, "sandbox-state") };
  writeRun(sandbox.stateDir, { id: RUN, status: "done", active: "", startedAt: 1 });
  const bus = createBusServer({ store: openMemoryStore(), token: TOKEN, ...(tasks ? { tasks: { env } } : {}) });
  const url = await bus.listen();
  t.after(() => bus.close());
  return { url, sandbox, cfg: { url, token: TOKEN, project: "proj", peer: "claude", session: LABEL, stateDir: sandbox.stateDir, peers: [] } };
}

const post = (url, op, body, token = TOKEN) => fetch(`${url}/patterns/${op}`, {
  method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
});

test("pattern_status and pattern_list in a sandbox read the host's runs and catalog through the bus", async (t) => {
  const { cfg, sandbox } = await hostBus(t);
  const env = { OPENSHELL_SANDBOX: "1", HOME: sandbox.HOME, XDG_CONFIG_HOME: sandbox.XDG_CONFIG_HOME };
  const status = OPS.find((op) => op.name === "pattern_status");
  const list = OPS.find((op) => op.name === "pattern_list");
  const run = await status.handler({ run: RUN, session: LABEL }, { cfg, env });
  assert.equal(run.status, "running", "the host's run, not the sandbox's stale copy");
  assert.equal(run.active, "builder");
  const { patterns } = await list.handler({ session: LABEL }, { cfg, env });
  assert.ok(patterns.some((p) => p.name === "hostonly"), "the host's global pattern is listed");
  await assert.rejects(status.handler({ run: "zzzzzz9", session: LABEL }, { cfg, env }), /unknown run "zzzzzz9"/);
  const local = await status.handler({ run: RUN, session: LABEL }, { cfg, env: { HOME: sandbox.HOME, XDG_CONFIG_HOME: sandbox.XDG_CONFIG_HOME } });
  assert.equal(local.status, "done", "the host path reads its own state dir");
});

test("the bus pattern routes need the bus token, a known route, valid args and a registered session", async (t) => {
  const { url, cfg } = await hostBus(t);
  assert.equal((await post(url, "status", { project: "proj", peer: "claude", args: { run: RUN, session: LABEL } }, "")).status, 401);
  const refused = async (op, body, status, pattern) => {
    const res = await post(url, op, body);
    assert.equal(res.status, status);
    assert.match((await res.json()).error, pattern);
  };
  await refused("status", { project: "proj", peer: "claude", args: { run: RUN, session: "0000000000000000" } }, 403, /not registered in project proj/);
  await refused("status", { project: "proj", peer: "claude", args: { run: "../x", session: LABEL } }, 400, /args.run/);
  await refused("list", { project: "proj", peer: "claude", args: { session: LABEL, path: "/etc" } }, 400, /args.path is not a known argument/);
  await refused("list", { project: "nope", peer: "claude", args: { session: LABEL } }, 404, /no project nope/);
  await refused("start", { project: "proj", peer: "claude", args: { session: LABEL } }, 404, /unknown pattern route/);
  assert.equal((await fetch(`${url}/patterns/list`, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 405);
  assert.equal((await busPatternCall(cfg, "status", { run: RUN, session: LABEL })).id, RUN);
});

test("a bus without a host answers 404 to pattern routes", async (t) => {
  const { cfg } = await hostBus(t, { tasks: false });
  await assert.rejects(busPatternCall(cfg, "list", { session: LABEL }), /serves no pattern runs/);
});
