// defaults.json "concurrency" and "fallbacks": defaults keep today's behaviour, and an invalid value never widens a limit.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CONCURRENCY_DEFAULTS, concurrencyLimits, concurrencyView, fallbackProblems, parseConcurrency } from "../lib/concurrency.ts";
import { tempDir } from "./helpers/tmp.mjs";

function envWith(t, defaults) {
  const home = tempDir(t, "temmo-concurrency-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state") };
  if (defaults !== undefined) {
    mkdirSync(join(home, "config", "temmo"), { recursive: true });
    writeFileSync(join(home, "config", "temmo", "defaults.json"), JSON.stringify(defaults));
  }
  return env;
}

test("no concurrency key keeps one factory run, three lanes and no team-run or start cap", (t) => {
  assert.deepEqual(CONCURRENCY_DEFAULTS, { factoryRuns: 1, teamRuns: null, lanes: 3, starts: {} });
  assert.deepEqual(parseConcurrency(undefined), { value: CONCURRENCY_DEFAULTS, set: [], problems: [] });
  assert.deepEqual(concurrencyLimits(envWith(t)), CONCURRENCY_DEFAULTS);
  assert.deepEqual(concurrencyLimits(envWith(t, { url: "http://127.0.0.1:8794" })), CONCURRENCY_DEFAULTS);
});

test("valid limits are read, and start labels are normalised harness or harness:model", () => {
  const parsed = parseConcurrency({ factoryRuns: 2, teamRuns: 4, lanes: 5, starts: { claude: 3, "claude:claude-opus-5-5": 2 } });
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.value, { factoryRuns: 2, teamRuns: 4, lanes: 5, starts: { claude: 3, "claude:claude-opus-5-5": 2 } });
  assert.deepEqual(parsed.set.sort(), ["factoryRuns", "lanes", "starts", "teamRuns"]);
  assert.equal(parseConcurrency({ teamRuns: null }).value.teamRuns, null, "null spells no cap");
});

test("each invalid field falls back to its default and names the problem", () => {
  const parsed = parseConcurrency({ factoryRuns: 0, teamRuns: "many", lanes: 2.5, starts: { claude: 0, "nope:x": 1, codex: 2 }, extra: 1 });
  assert.deepEqual(parsed.value, { ...CONCURRENCY_DEFAULTS, starts: { codex: 2 } });
  assert.deepEqual(parsed.set, ["starts"]);
  assert.equal(parsed.problems.length, 6, parsed.problems.join("\n"));
  assert.match(parsed.problems.join("\n"), /concurrency\.extra is not a known limit/);
  assert.match(parsed.problems.join("\n"), /factoryRuns must be a whole number from 1 to 8/);
  assert.match(parsed.problems.join("\n"), /teamRuns must be null \(no cap\) or a whole number from 1 to 32/);
  assert.match(parsed.problems.join("\n"), /"nope:x" is not a harness or harness:model/);
  assert.deepEqual(parseConcurrency([1]).problems, ["concurrency must be an object"]);
  assert.deepEqual(parseConcurrency({ starts: [] }).problems, ["concurrency.starts must map harness or harness:model to a number"]);
});

test("fallbacks take a harness or harness:model, as the role chain does", () => {
  assert.deepEqual(fallbackProblems(undefined), []);
  assert.deepEqual(fallbackProblems(["claude:claude-opus-5-5", "cursor"]), []);
  assert.deepEqual(fallbackProblems("claude"), ["fallbacks must be a list of harness or harness:model"]);
  assert.deepEqual(fallbackProblems(["claude:", 3]), ['fallbacks[0] "claude:" is not a harness or harness:model', "fallbacks[1] 3 is not a harness or harness:model"]);
});

test("the view names the file, what was set, the spawn caps and every problem", (t) => {
  const env = envWith(t, { concurrency: { lanes: 4, factoryRuns: 99 }, fallbacks: ["claude:claude-haiku-5-5", "bogus"] });
  const view = concurrencyView(env);
  assert.equal(view.file, join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"));
  assert.equal(view.exists, true);
  assert.equal(view.limits.lanes, 4);
  assert.equal(view.limits.factoryRuns, 1);
  assert.deepEqual(view.set, ["lanes"]);
  assert.deepEqual(view.fallbacks, ["claude:claude-haiku-5-5", "bogus"]);
  assert.deepEqual(view.spawn, { children: 4, depth: 2 });
  assert.equal("notApplied" in view, false, "the runner applies every limit, so the view marks none as not applied");
  assert.equal(view.problems.length, 2, view.problems.join("\n"));
  assert.equal(concurrencyView(envWith(t)).exists, false);
});
