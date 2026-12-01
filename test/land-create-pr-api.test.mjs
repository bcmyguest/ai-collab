// POST /api/land create-pr: a thread's branch opens its PR through the same sign-in and same-origin checks as the merge.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const PR_URL = "https://github.com/o/r/pull/21";
const origin = "https://ui.example.test";
const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };
const THREAD = "th_0123456789abcdef";

function createRequest(login, body, { sameOrigin = true } = {}) {
  return new Request(origin + "/api/land", {
    method: "POST",
    headers: { ...(login ? { "x-test-login": login } : {}), ...(sameOrigin ? { origin } : {}), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function setup(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "operator" });
  const cfg = loadConfig(env);
  const opened = [];
  const land = {
    list: async () => [],
    merge: async () => ({ merged: true }),
    open: async (branch, cwd, proof) => { opened.push({ branch, cwd, proof }); return { url: PR_URL, created: true }; },
    startDeploy: async () => {},
    lastDeploy: async () => null,
  };
  const ui = createUi({ cfg, allowedOrigin: origin, env, auth, land });
  t.after(() => ui.close());
  return { ui, cfg, opened };
}

test("POST /api/land create-pr without sign-in is refused and opens nothing", async (t) => {
  const { ui, cfg, opened } = await setup(t);
  const response = await ui.handle(createRequest(null, { project: cfg.project, thread: THREAD }), "create-pr");
  assert.equal(response.status, 401);
  assert.deepEqual(opened, []);
});

test("POST /api/land create-pr from another origin is refused", async (t) => {
  const { ui, cfg, opened } = await setup(t);
  const response = await ui.handle(createRequest("alice", { project: cfg.project, thread: THREAD }, { sameOrigin: false }), "create-pr");
  assert.equal(response.status, 403);
  assert.deepEqual(opened, []);
});

test("POST /api/land create-pr rejects a malformed thread id and an unknown thread", async (t) => {
  const { ui, cfg, opened } = await setup(t);
  const malformed = await ui.handle(createRequest("alice", { project: cfg.project, thread: "../x" }), "create-pr");
  assert.equal(malformed.status, 400);
  const unknown = await ui.handle(createRequest("alice", { project: cfg.project, thread: THREAD }), "create-pr");
  assert.equal(unknown.status, 404);
  assert.deepEqual(opened, []);
});
