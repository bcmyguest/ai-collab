// The Concurrency limits sheet renders each state from the /api/concurrency answer.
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
const { ConcurrencyBody } = exports;
const render = (loaded) => renderToStaticMarkup(createElement(ConcurrencyBody, { loaded }));
const VIEW = {
  file: "/home/op/.config/temmo/defaults.json", exists: true, set: [], notApplied: ["factoryRuns", "teamRuns", "lanes", "starts"],
  limits: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: {} }, fallbacks: [], spawn: { children: 4, depth: 2 }, problems: [],
};

test("loading and error states say what is happening", () => {
  assert.match(render({ status: "loading" }), /Loading limits/);
  assert.match(render({ status: "error", error: "Sign in" }), /Could not load limits: Sign in/);
});

test("defaults show as defaults, with no not-applied note", () => {
  const html = render({ status: "ready", view: VIEW });
  assert.match(html, /<dt[^>]*>Factory runs at once<\/dt>.*?>1<.*?Default/s);
  assert.match(html, /Team runs at once, per project.*?No limit/s);
  assert.match(html, /Feature lanes per factory run.*?>3</s);
  assert.match(html, /None set; each team&#x27;s own fallbacks apply/);
  assert.match(html, /4 live, 2 levels deep/);
  assert.match(html, /Edit <code>concurrency<\/code> and <code>fallbacks<\/code> in \/home\/op\/.config\/temmo\/defaults.json/);
  assert.doesNotMatch(html, /Not applied yet/);
  assert.match(render({ status: "ready", view: { ...VIEW, exists: false } }), /No defaults.json yet/);
});

test("a set limit the code does not read yet says what runs today", () => {
  const html = render({ status: "ready", view: { ...VIEW, set: ["factoryRuns", "starts"], limits: { ...VIEW.limits, factoryRuns: 2, starts: { "claude:claude-opus-5-5": 2 } }, fallbacks: ["claude:claude-haiku-5-5"] } });
  assert.match(html, /Set in defaults.json/);
  assert.match(html, /Not applied yet: the factory still starts a run only while none is unsettled\./);
  assert.match(html, /<li>claude:claude-opus-5-5: 2<\/li>/);
  assert.match(html, /<ol[^>]*><li>claude:claude-haiku-5-5<\/li><\/ol>/);
});

test("problems in defaults.json are listed", () => {
  const html = render({ status: "ready", view: { ...VIEW, problems: ["concurrency.lanes must be a whole number from 1 to 8"] } });
  assert.match(html, /aria-label="Problems in defaults.json"/);
  assert.match(html, /lanes must be a whole number from 1 to 8/);
});

test("the console opens the sheet from the app menu", () => {
  const console = readFileSync(new URL("../web/app/chat-console.jsx", import.meta.url), "utf8");
  const sidebar = readFileSync(new URL("../web/app/thread-sidebar.tsx", import.meta.url), "utf8");
  assert.match(console, /openConcurrency: \(\) => setConcurrencyOpen\(true\)/);
  assert.match(console, /<ConcurrencyLimits\/>/);
  assert.match(sidebar, /onSelect=\{openConcurrency\}>.*Concurrency limits/);
});
