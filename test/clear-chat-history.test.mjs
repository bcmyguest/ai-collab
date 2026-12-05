import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { openHistory } from "../web/server/history.ts";
import { createUi } from "../web/server/ui.ts";
import { afterClear } from "../web/lib/project-feed.js";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { sse } from "./helpers/ui-stream.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8796";
const SESSION = "bob#0123456789abcdef";

test("afterClear keeps only items newer than the marker", () => {
  const items = [{ id: "a", time: 10 }, { id: "b", time: 20 }, { id: "c", time: 30 }];
  assert.equal(afterClear(items, 0), items);
  assert.deepEqual(afterClear(items, 20).map(item => item.id), ["c"]);
});

test("the clear marker survives reopening the history store and restore removes it", (t) => {
  const stateDir = tempDir(t, "temmo-clear-history-");
  const cfg = { stateDir, url: "http://bus", token: "t" };
  const first = openHistory(cfg);
  assert.equal(first.cleared("x"), 0);
  first.clear("x", 42.5);
  first.close();
  const second = openHistory(cfg);
  t.after(() => second.close());
  assert.equal(second.cleared("x"), 42.5);
  assert.equal(second.cleared("y"), 0);
  second.clear("x", 0);
  assert.equal(second.cleared("x"), 0);
});

test("clear-history marks the project and session chats apart, keeps messages, and restores", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "temmo-clear-ui-");
  const xdg = tempDir(t, "temmo-xdg-");
  const env = { ...peerEnv(fake, { peer: "alice" }), XDG_CONFIG_HOME: xdg };
  mkdirSync(path.join(xdg, "temmo"), { recursive: true });
  writeFileSync(path.join(xdg, "temmo", "projects.json"), JSON.stringify([{ project: "demo", root }]));
  const ui = createUi({ cfg: loadConfig(env), env });
  t.after(() => ui.close());

  const post = (action, body) => ui.handle(new Request(`${base}/api/${action}`, {
    method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), action);
  async function snapshot(query = "") {
    const ctrl = new AbortController();
    const stream = sse(ui.events(new Request(`${base}/api/events?project=demo${query}`, { signal: ctrl.signal })));
    const first = (await stream.next()).value;
    ctrl.abort();
    return first.data;
  }
  const sessionQuery = "&session=" + encodeURIComponent(SESSION);

  assert.equal((await post("send", { project: "demo", target: "all", body: "Before the clear" })).status, 201);
  assert.equal((await snapshot()).cleared, 0);

  const before = Date.now() / 1000;
  assert.equal((await post("clear-history", { project: "demo" })).status, 200);
  const cleared = await snapshot();
  assert.ok(cleared.cleared >= before - 1 && cleared.cleared <= Date.now() / 1000 + 1);
  assert.ok(cleared.messages.some(item => item.body === "Before the clear"), "the messages stay; only the view hides them");
  assert.equal((await snapshot(sessionQuery)).cleared, 0, "a session chat has its own marker");

  assert.equal((await post("clear-history", { project: "demo", session: SESSION })).status, 200);
  assert.ok((await snapshot(sessionQuery)).cleared > 0);
  assert.equal((await post("clear-history", { project: "demo", session: "not a session" })).status, 400);
  assert.equal((await post("clear-history", { project: "demo", restore: "yes" })).status, 400);

  assert.equal((await post("clear-history", { project: "demo", restore: true })).status, 200);
  assert.equal((await snapshot()).cleared, 0);
  assert.ok((await snapshot(sessionQuery)).cleared > 0, "restoring the project chat leaves the session marker");
});
