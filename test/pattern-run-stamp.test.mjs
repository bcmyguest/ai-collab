// A host pattern role is started with its run id, as an openshell role is, so its turns are stamped.
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { startRun } from "../lib/pattern-runs.ts";
import { saveTeamText } from "../lib/catalog/patterns.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { setup } from "./helpers/runner-ctx.mjs";

test("a host pattern role starts with the run id and its role", async () => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  try {
    await saveTeamText(ctx.cfg, "stamped", `digraph stamped {
      builder [agent=claude, prompt="Build"];
      builder -> done [on="ready"];
    }`, ctx.env, {});
    const starts = [];
    const start = async (cfg, options) => { starts.push(options); return { status: "running", session: "claude#00000000" }; };
    const run = await startRun(ctx.cfg, "stamped", "Ship it", ctx.env, { start });
    assert.equal(starts.length, 1);
    assert.equal(starts[0].patternRun, run.id);
    assert.equal(starts[0].patternRole, "builder");
    assert.notEqual(starts[0].place, "openshell");
  } finally {
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  }
});
