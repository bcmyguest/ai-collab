import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDot } from "../lib/catalog/dot.ts";
import { patternFromTeam, validatePattern, withExtras } from "../lib/catalog/pattern-model.ts";
import { toDot, toGraph } from "../web/lib/pattern-graph.js";

const TEMPLATES = new URL("../lib/team-templates/", import.meta.url);
const graphAttrs = (team) => ({ description: team.description, maxVisits: team.maxVisits, permission: team.permission, landing: team.landing, fallbacks: team.fallbacks });

for (const name of readdirSync(TEMPLATES)) {
  test(`the web graph's DOT keeps every graph attribute of the shipped ${name} team`, () => {
    const team = parseDot(readFileSync(new URL(`${name}/team.dot`, TEMPLATES), "utf8"));
    const pattern = withExtras(validatePattern(patternFromTeam(team), []), team);
    const back = parseDot(toDot(toGraph(pattern), team.name));
    assert.deepEqual(graphAttrs(back), graphAttrs(team));
  });
}

test("the web graph's DOT writes permission, landing and fallbacks", () => {
  const text = 'digraph t {\n  graph [permission="acceptEdits", landing="pr", fallbacks="claude:claude-opus-5-5, claude:claude-haiku-5-5"];\n  a [agent="codex", prompt="Do it."];\n  a -> done [on="ok"];\n}';
  const team = parseDot(text);
  const pattern = withExtras(validatePattern(patternFromTeam(team), []), team);
  const dot = toDot(toGraph(pattern), "t");
  assert.match(dot, /graph \[permission="acceptEdits", landing="pr", fallbacks="claude:claude-opus-5-5,claude:claude-haiku-5-5"\];/);
});
