import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fetchAgents, hostAgentDirectory } from "../lib/agents-route.ts";
import { createBusServer, openMemoryStore } from "../lib/bus.ts";
import { sessionLabel } from "../lib/config.ts";
import { processStart } from "../lib/process.ts";
import { OPS } from "../lib/surfaces/ops.ts";
import { tempDir } from "./helpers/tmp.mjs";

const TOKEN = "tok";

async function hostBus(t, { directory = true } = {}) {
  const root = tempDir(t, "sandbox-agents-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), AI_COLLAB_STATE_DIR: join(root, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([{ root: join(root, "proj"), project: "proj" }]));
  const registry = join(env.AI_COLLAB_STATE_DIR, "proj", "registry");
  mkdirSync(registry, { recursive: true });
  const write = (native, tags) => {
    const id = `claude#${sessionLabel(native)}`;
    writeFileSync(join(registry, `${id}.json`), JSON.stringify({
      id, sessionId: native, cwd: "/repo", harness: "claude", event: "SessionStart", seenAt: Date.now(), pid: process.pid, pidStart: processStart(process.pid), tags,
    }));
    return id;
  };
  const reviewer = write("host-reviewer", ["role:reviewer"]);
  const builder = write("host-builder", ["role:builder"]);
  const bus = createBusServer({ store: openMemoryStore(), token: TOKEN, ...(directory ? { directory: hostAgentDirectory(env) } : {}) });
  const url = await bus.listen();
  t.after(() => bus.close());
  return { url, reviewer, builder, sandboxState: join(root, "sandbox-state") };
}

test("the bus serves the host's agent directory behind its token", async (t) => {
  const { url, reviewer, builder } = await hostBus(t);
  assert.equal((await fetch(`${url}/agents?project=proj`)).status, 401);
  const all = await fetchAgents({ url, token: TOKEN, project: "proj" });
  assert.deepEqual(all.map((a) => a.address).sort(), [reviewer, builder].sort());
  assert.deepEqual((await fetchAgents({ url, token: TOKEN, project: "proj" }, { tags: ["role:reviewer"] })).map((a) => a.address), [reviewer]);
  await assert.rejects(fetchAgents({ url, token: TOKEN, project: "other" }), /answered 404/);
  await assert.rejects(fetchAgents({ url, token: TOKEN, project: "../etc" }), /answered 400/);
  const post = await fetch(`${url}/agents?project=proj`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(post.status, 405);
});

test("list_agents in a sandbox lists the host's sessions through the bus; on the host it reads the registry", async (t) => {
  const { url, reviewer, sandboxState } = await hostBus(t);
  const op = OPS.find((o) => o.name === "list_agents");
  const cfg = { url, token: TOKEN, project: "proj", stateDir: sandboxState, peers: [] };
  const sandboxed = await op.handler({ tags: ["role:reviewer"] }, { cfg, env: { OPENSHELL_SANDBOX: "1" }, host: "opencode" });
  assert.deepEqual(sandboxed.agents.map((a) => a.address), [reviewer]);
  assert.deepEqual(await op.handler({}, { cfg, env: {}, host: "opencode" }), { agents: [] }, "the host path reads its own registry, empty here");
});

test("a sandbox whose bus serves no directory falls back to its own registry", async (t) => {
  const { url, sandboxState } = await hostBus(t, { directory: false });
  const op = OPS.find((o) => o.name === "list_agents");
  const cfg = { url, token: TOKEN, project: "proj", stateDir: sandboxState, peers: [] };
  assert.deepEqual(await op.handler({}, { cfg, env: { OPENSHELL_SANDBOX: "1" }, host: "opencode" }), { agents: [] });
});
