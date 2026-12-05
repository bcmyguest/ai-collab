// The Concurrency limits sheet lists the starts waiting in the runner's start queue, with a cancel for a waiting one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/concurrency.tsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const exports = {};
new Function("require", "exports", code)(require, exports);
const { ConcurrencyBody, cancelQueued } = exports;
const VIEW = {
  file: "/f", exists: true, set: ["starts"], limits: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: { codex: 1 } }, fallbacks: [], spawn: { children: 4, depth: 2 }, problems: [],
};
const render = (view, cancel) => renderToStaticMarkup(createElement(ConcurrencyBody, { loaded: { status: "ready", view }, cancel }));
const start = (extra) => ({ id: "start-queue-1", project: "demo", harness: "codex", model: null, queuedAt: Date.UTC(2026, 11, 5, 9), position: 1, state: "waiting", waitingOn: ["codex"], parent: null, patternRun: null, patternRole: null, ...extra });

test("a set limit carries no not-applied note: every limit is applied", () => {
  assert.doesNotMatch(render({ ...VIEW, queued: [] }), /Not applied yet/);
});

test("the waiting starts show in queue order with what each waits on and a cancel for a waiting one", () => {
  const html = render({ ...VIEW, queued: [
    start({ patternRun: "fac0001", patternRole: "lane" }),
    start({ id: "start-queue-2", position: 2, model: "gpt-6", parent: "claude#0123456789abcdef", waitingOn: [] }),
    start({ id: "start-queue-3", position: 3, state: "admitted", waitingOn: [] }),
  ] }, () => {});
  assert.match(html, /aria-label="Waiting starts"/);
  assert.match(html, /1\.<\/span><span[^>]*>codex<\/span><span[^>]*>role lane of run fac0001 · demo · since [^<]* · codex full/);
  assert.match(html, /codex:gpt-6<\/span><span[^>]*>child of claude#0123456789abcdef · demo · since [^<]* · behind an earlier start/);
  assert.match(html, /operator start · demo · since [^<]* · opening now/);
  assert.equal(html.match(/>Cancel</g).length, 2, "an opening start has no cancel");
});

test("an empty queue and a silent runner each say so", () => {
  assert.match(render({ ...VIEW, queued: [] }), /No start is waiting/);
  assert.match(render({ ...VIEW, queued: null }), /The session runner did not answer/);
  assert.doesNotMatch(render(VIEW), /Waiting starts/, "a view without the queue field shows no section");
});

test("cancel sends DELETE with the id and returns the refreshed view or the refusal", async () => {
  const calls = [];
  const ok = await cancelQueued("start-queue-1", async (url, init) => { calls.push([url, init.method]); return new Response(JSON.stringify(VIEW), { status: 200 }); });
  assert.deepEqual(calls, [["/api/start-queue?id=start-queue-1", "DELETE"]]);
  assert.equal(ok.ok, true);
  const refused = await cancelQueued("start-queue-1", async () => new Response(JSON.stringify({ error: "That start already has its slot and is opening" }), { status: 409 }));
  assert.deepEqual(refused, { ok: false, error: "That start already has its slot and is opening" });
});
