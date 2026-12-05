// A thread's ended sessions fold behind one "N ended sessions" row, shut unless the open session is among them.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const WEB = new URL("../web/", import.meta.url).pathname;
await swc.loadBindings();
const cache = new Map();
const resolve = (base) => ["", ".tsx", ".ts", ".jsx", ".js"].map(ext => base + ext).find(file => existsSync(file) && !file.endsWith("/"));
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const { code } = swc.transformSync(readFileSync(file, "utf8"), {
    filename: file, jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" },
  });
  const local = (id) => {
    const base = id.startsWith("@/") ? path.join(WEB, id.slice(2)) : id.startsWith(".") ? path.resolve(path.dirname(file), id) : null;
    const found = base && resolve(base.replace(/\.js$/, ""));
    return found ? load(found) : require(id);
  };
  new Function("require", "exports", "module", code)(local, exports, { exports });
  return exports;
}
const { SessionTree, endedSession } = load(path.join(WEB, "app/thread-sessions.tsx"));

const NOW = 1_800_000_000_000;
const live = { id: "claude#0000000000000001", peer: "claude", name: "live lead", online: true, lastActivityAt: NOW };
const done = { id: "codex#0000000000000002", peer: "codex", name: "finished helper", gone: true };
const doneParent = { id: "claude#0000000000000003", peer: "claude", name: "ended parent", gone: true };
const liveKid = { id: "cursor#0000000000000004", peer: "cursor", name: "live child", online: true, lastActivityAt: NOW, parent: doneParent.id };
const all = [live, done, doneParent, liveKid];
const render = (sessions, selected = { level: "thread" }) => renderToStaticMarkup(createElement(SessionTree, { sessions, all, label: "Sessions", selected, now: NOW, open: () => {} }));

test("endedSession holds only for a gone session whose children have all ended", () => {
  assert.equal(endedSession(live, all), false);
  assert.equal(endedSession(done, all), true);
  assert.equal(endedSession(doneParent, all), false, "a live child keeps its ended parent in view");
  assert.equal(endedSession(doneParent, [doneParent, { ...liveKid, gone: true }]), true);
});

test("ended sessions start folded behind a count while live ones stay listed", () => {
  const html = render([live, done]);
  assert.match(html, /aria-expanded="false"[^>]*>.*1 ended session</s);
  assert.match(html, /data-session="claude#0000000000000001"/);
  assert.doesNotMatch(html, /data-session="codex#0000000000000002"/);
  assert.match(render([live, done, { id: "pi#0000000000000005", peer: "pi", gone: true }]), /2 ended sessions/);
});

test("a thread with no ended session shows no ended row", () => {
  assert.doesNotMatch(render([live]), /data-ended-group/);
});

test("an ended parent with a live child stays in view", () => {
  const html = render([doneParent, liveKid]);
  assert.doesNotMatch(html, /data-ended-group/);
  assert.match(html, /data-session="cursor#0000000000000004"/);
});

test("the ended row starts open when the open session is one of them", () => {
  const html = render([live, done], { level: "session", session: done.id });
  assert.match(html, /aria-expanded="true"[^>]*>.*1 ended session</s);
  assert.match(html, /data-session="codex#0000000000000002"[^>]*aria-current="page"/);
});
