// Call nodes in the web team graph: they keep the team they run, open that team's graph, and feed the map of team calls.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseDot } from "../lib/catalog/dot.ts";
import { patternFromTeam, validatePattern, withExtras } from "../lib/catalog/pattern-model.ts";
import * as graphLib from "../web/lib/pattern-graph.js";

const { PAD, layoutGraph, teamCallGraph, toDot, toGraph } = graphLib;
const TEMPLATES = new URL("../lib/team-templates/", import.meta.url);
const shipped = readdirSync(TEMPLATES).map(name => {
  const team = parseDot(readFileSync(new URL(`${name}/team.dot`, TEMPLATES), "utf8"));
  return { ...withExtras(validatePattern(patternFromTeam(team), []), team), source: "built-in" };
});
const factory = shipped.find(pattern => pattern.name === "factory");

const require = createRequire(import.meta.url);
await swc.loadBindings();
function load(path, dependencies) {
  const { code } = swc.transformSync(readFileSync(new URL(path, import.meta.url), "utf8"), {
    jsc: { parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" },
  });
  const exports = {};
  new Function("require", "exports", code)(id => dependencies[id] ?? require(id), exports);
  return exports;
}
const leaves = {
  "@/components/ui/button": { Button: ({ children, ...props }) => createElement("button", props, children) },
  "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  "@/lib/pattern-graph": graphLib,
  "@/lib/pattern-view": await import("../web/lib/pattern-view.js"),
};
const { RoleGraph } = load("../web/app/pattern-graph.jsx", leaves);
const { PatternsPage } = load("../web/app/patterns-page.jsx", {
  ...leaves, "./pattern-graph": { RoleGraph, HandoffDiagram: () => null, ConfirmButton: () => null },
  "./cards": { SuspensionCard: () => null }, "./team-author": { TeamAuthor: () => null }, "./team-editor": { TeamEditor: () => null },
});

test("a call node keeps the team it runs in the graph and in the graph's DOT", () => {
  const nodes = toGraph(factory).nodes.filter(node => node.pattern);
  assert.deepEqual(nodes.map(node => [node.id, node.pattern, node.count]), [["feature", "feature", 3], ["blitz", "blitz", 1], ["antimemetics", "antimemetics", 1], ["release", "release", 1]]);
  const back = parseDot(toDot(toGraph(factory), "factory"));
  assert.deepEqual(back.nodes.filter(node => node.pattern).map(node => node.pattern), ["feature", "blitz", "antimemetics", "release"]);
});

test("the team map draws factory calling feature, blitz, antimemetics and release, factory on top", () => {
  const map = teamCallGraph(shipped);
  assert.deepEqual(map.edges.filter(edge => edge.from === "factory").map(edge => [edge.to, edge.on]),
    [["feature", "feature ×3"], ["blitz", "blitz"], ["antimemetics", "antimemetics"], ["release", "release"]]);
  assert.ok(map.roots.includes("factory"));
  assert.ok(map.nodes.every(node => node.pattern === node.id), "every called team is listed, so every node opens it");
  const geo = layoutGraph(map);
  const at = new Map(geo.nodes.map(node => [node.id, node]));
  assert.equal(at.get("factory").y, PAD);
  for (const name of ["feature", "blitz", "antimemetics", "release"]) assert.ok(at.get(name).y > PAD, `${name} sits below factory`);
});

test("a team the list does not have shows in the map but opens nothing", () => {
  const map = teamCallGraph([{ name: "a", roles: [{ id: "x", pattern: "ghost" }], handoffs: [] }, { name: "b", roles: [{ id: "y", pattern: "a" }], handoffs: [] }]);
  assert.deepEqual(map.roots, ["b"]);
  assert.deepEqual(map.nodes.map(node => [node.id, node.pattern ?? null, node.detail]), [["b", "b", "1 role"], ["a", "a", "1 role"], ["ghost", null, "not listed"]]);
  assert.deepEqual(layoutGraph(map).nodes.map(node => [node.id, node.depth]), [["b", 0], ["a", 1], ["ghost", 2]]);
});

test("the factory graph links each call node to its team only when it can open one", () => {
  const graph = toGraph(factory);
  const linked = renderToStaticMarkup(createElement(RoleGraph, { graph, openTeam: () => {} }));
  for (const name of ["feature", "blitz", "antimemetics", "release"]) assert.match(linked, new RegExp(`role="link" tabindex="0" aria-label="Open team ${name}"`));
  assert.match(linked, /runs @feature/);
  assert.doesNotMatch(linked, /Open team pm/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(RoleGraph, { graph })), /role="link"/);
});

test("the patterns list shows the team map and a team page keeps Refine with agent", () => {
  const props = { data: { patterns: shipped.map(pattern => ({ ...pattern, source: pattern.name === "factory" ? "project" : "built-in" })), runs: [] }, project: "demo", navigate: () => {}, call: async () => ({}) };
  const list = renderToStaticMarkup(createElement(PatternsPage, { ...props, selected: {} }));
  assert.match(list, /How teams call each other/);
  assert.match(list, /aria-label="Open team release"/);
  const page = renderToStaticMarkup(createElement(PatternsPage, { ...props, selected: { pattern: "factory" } }));
  assert.match(page, /aria-label="Open team feature"/);
  assert.match(page, /<button type="button"[^>]*>runs @(<!-- -->)?feature<\/button>/);
  assert.match(page, /Refine with agent/);
});
