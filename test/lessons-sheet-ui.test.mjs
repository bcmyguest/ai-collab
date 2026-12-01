// The Harness lessons sheet renders each state from the /api/lessons answer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as view from "../web/lib/lessons-view.js";

const require = createRequire(import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/lessons.tsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const exports = {};
new Function("require", "exports", code)((id) => (id === "@/lib/lessons-view" ? view : require(id)), exports);
const { LessonsBody } = exports;
const render = (loaded) => renderToStaticMarkup(createElement(LessonsBody, { loaded, openTask: () => {} }));

test("loading, error and empty states say what is happening", () => {
  assert.match(render({ status: "loading" }), /Loading lessons/);
  assert.match(render({ status: "error", error: "Unknown project" }), /Could not load lessons: Unknown project/);
  assert.match(render({ status: "ready", library: { project: "demo", harnesses: [] } }), /No lessons for demo yet\. Reflection reads each ended session/);
});

test("a library lists each lesson with its cue, reach, evidence and the task proposing it", () => {
  const html = render({ status: "ready", library: { project: "demo", harnesses: [{ harness: "claude", lessons: [
    { cue: "pushing work", lesson: "Push the branch; a hook refuses main.", evidence: "push to main refused", at: 1_000, seen: 3, lastAt: 3_000, also: ["refused again"], promoted: "fold-a-recurring-claude" },
    { lesson: "Use uv run pytest.", evidence: "bare pytest missing", at: 2_000 },
  ] }] } });
  assert.match(html, /2 lessons learned in demo, 1 proposed for the harness\./);
  assert.match(html, /aria-label="claude lessons"/);
  assert.match(html, /When pushing work/);
  assert.match(html, /Seen in 3 sessions/);
  assert.match(html, /<button type="button"[^>]*>proposed as task fold-a-recurring-claude<\/button>/);
  assert.match(html, /<summary[^>]*>Evidence<\/summary>.*push to main refused.*refused again/s);
  assert.match(html, /Any session/);
  assert.match(html, /Seen in 1 session</);
});

test("the console opens the sheet from the app menu", () => {
  const console = readFileSync(new URL("../web/app/chat-console.jsx", import.meta.url), "utf8");
  const sidebar = readFileSync(new URL("../web/app/thread-sidebar.tsx", import.meta.url), "utf8");
  assert.match(console, /openLessons: \(\) => setLessonsOpen\(true\)/);
  assert.match(console, /<HarnessLessons project=/);
  assert.match(sidebar, /onSelect=\{openLessons\}>.*Harness lessons/);
});
