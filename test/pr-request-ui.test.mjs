// The Create PR card end to end on the UI server: the agent's request, the operator's tap opening the PR
// host-side from the thread record (never the agent's claim), and the close plus channel post that follow.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWireEnvelope } from "../lib/agui.ts";
import { loadConfig } from "../lib/config.ts";
import { requestPr } from "../lib/pr-card.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";

const base = "http://127.0.0.1:8795";
const SESSION = "aabbccddeeff0011";
const PR_URL = "https://github.com/o/r/pull/21";
const NOTE = "npm test: 42 passing";

const envelopes = fake => fake.state.publishes
  .map(p => { try { return parseWireEnvelope(p.message); } catch { return null; } });

async function setup(t, { branch = "feat/pr-card" } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "operator" }));
  const agent = { ...loadConfig(peerEnv(fake, { peer: "codex" })), session: SESSION };
  const thread = { id: "th_0123456789abcdef", project: "demo", title: "PR card", worktree: "/wt/pr-card", branch, status: "active", sessions: [`codex#${SESSION}`], prs: [] };
  const attached = [];
  const store = {
    list: async () => [thread],
    get: async (id) => { if (id !== thread.id) throw Object.assign(new Error("Unknown thread"), { status: 404 }); return thread; },
    attachPr: async (id, pr) => { attached.push([id, pr]); return thread; },
  };
  const opened = [];
  const land = {
    list: async () => [], merge: async () => ({}), startDeploy: async () => {}, lastDeploy: async () => null,
    open: async (branch_, cwd, proof) => { opened.push({ branch: branch_, cwd, proof }); return { url: PR_URL, created: true }; },
  };
  const ui = createUi({ cfg, env: process.env, land, threadClient: () => store });
  t.after(() => ui.close());
  const post = userAction => ui.handle(new Request(`${base}/api/a2ui`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ project: "demo", forwardedProps: { a2uiAction: { userAction } } }),
  }), "a2ui");
  const streamOf = (ctrl) => sse(ui.events(new Request(`${base}/api/events?project=demo`, { signal: ctrl.signal })));
  return { fake, cfg, agent, ui, post, opened, attached, thread, streamOf };
}

// One loop over the event stream until the PR surface shows the given text; taps once it is open.
async function untilSurface(t, setup_, id, tap, expect) {
  const ctrl = new AbortController();
  t.after(() => { ctrl.abort(); });
  const timer = setTimeout(() => ctrl.abort(), 8000);
  t.after(() => clearTimeout(timer));
  let tapped = false;
  for await (const frame of setup_.streamOf(ctrl)) {
    if (frame.event !== "surface" || frame.data.id !== "pr-" + id) continue;
    const json = JSON.stringify(frame.data.operations);
    if (!tapped) { await tap(); tapped = true; continue; }
    if (json.includes(expect)) return true;
  }
  return false;
}

test("Create PR tap opens the thread's PR host-side, attaches it, and posts the url", async (t) => {
  const s = await setup(t);
  const id = await requestPr(s.agent, NOTE, "codex");
  const tap = async () => {
    const response = await s.post({ name: "create-pr", surfaceId: "pr-" + id, context: { id } });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.status, "PR opened");
    assert.equal(body.url, PR_URL);
  };
  assert.equal(await untilSurface(t, s, id, tap, "Opened " + PR_URL), true);
  // The host clone and the thread's branch: what the thread record says, not anything the agent sent.
  assert.deepEqual(s.opened, [{ branch: "feat/pr-card", cwd: "/wt/pr-card", proof: NOTE }]);
  assert.deepEqual(s.attached, [[s.thread.id, { number: 21, url: PR_URL, head: "feat/pr-card", base: "main", state: "open" }]]);
  const events = envelopes(s.fake);
  assert.ok(events.some(e => e?.kind === "approval-end" && e.id === id && e.reason === "allowed" && e.url === PR_URL));
  assert.ok(events.some(e => e?.kind === "msg" && e.system === true && String(e.body).includes(PR_URL)));
});

test("Dismiss closes the card and opens nothing", async (t) => {
  const s = await setup(t);
  const id = await requestPr(s.agent, NOTE, "codex");
  const tap = async () => {
    const response = await s.post({ name: "dismiss", surfaceId: "pr-" + id, context: { id } });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { status: "Dismissed" });
  };
  assert.equal(await untilSurface(t, s, id, tap, "Dismissed"), true);
  assert.deepEqual(s.opened, []);
  assert.deepEqual(s.attached, []);
  assert.ok(envelopes(s.fake).some(e => e?.kind === "approval-end" && e.id === id && e.reason === "skipped"));
});

test("a thread with no branch refuses and closes the card with the reason", async (t) => {
  const s = await setup(t, { branch: "" });
  const id = await requestPr(s.agent, NOTE, "codex");
  const tap = async () => {
    const response = await s.post({ name: "create-pr", surfaceId: "pr-" + id, context: { id } });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).status, "Refused");
  };
  assert.equal(await untilSurface(t, s, id, tap, "Could not open"), true);
  assert.deepEqual(s.opened, []);
  assert.ok(envelopes(s.fake).some(e => e?.kind === "approval-end" && e.id === id && e.reason === "cancelled" && /no branch/.test(String(e.why))));
});

test("a second tap on a closed card is refused", async (t) => {
  const s = await setup(t);
  const id = await requestPr(s.agent, NOTE, "codex");
  const tap = async () => {
    const first = await s.post({ name: "create-pr", surfaceId: "pr-" + id, context: { id } });
    assert.equal(first.status, 201);
    const again = await s.post({ name: "create-pr", surfaceId: "pr-" + id, context: { id } });
    assert.equal(again.status, 409);
  };
  assert.equal(await untilSurface(t, s, id, tap, "Opened " + PR_URL), true);
});
