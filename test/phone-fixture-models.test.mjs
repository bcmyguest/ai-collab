// The phone fixture lists models without starting a harness CLI: a probe that outlived close() wrote into the
// removed fixture HOME and left a /tmp dir behind on every browser test.
import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureModels, phoneFixture } from "../tools/smoke-ui.mjs";
import { tempDir } from "./helpers/tmp.mjs";

// cursor-agent, opencode and pi stand-ins that record being started.
function fakeHarnesses(t) {
  const bin = tempDir(t, "ai-collab-fixture-bin-");
  const marker = join(bin, "probed");
  for (const name of ["cursor-agent", "opencode", "pi"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> ${marker}\necho '[]'\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, marker };
}

test("the fixture's model lists start no cursor-agent, opencode or pi", async (t) => {
  const { bin, marker } = fakeHarnesses(t);
  const home = tempDir(t, "ai-collab-fixture-home-");
  const models = await fixtureModels(join(home, "state"), { HOME: home, PATH: `${bin}:${process.env.PATH}` }, { peers: ["claude", "codex", "cursor", "opencode", "pi"] });
  assert.ok(models.claude.length > 0);
  assert.deepEqual([models.cursor, models.opencode, models.pi], [[], [], []]);
  assert.equal(existsSync(marker), false, "a harness CLI was started for the model list");
});

test("the fixture UI answers /api/models without a harness CLI", { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1" }, async (t) => {
  const { bin, marker } = fakeHarnesses(t);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
  const fixture = await phoneFixture({ peers: "claude,codex,cursor,opencode,pi" });
  try {
    const response = await fetch(`${fixture.url}/api/models`, { method: "POST", headers: { "content-type": "application/json", origin: fixture.url }, body: JSON.stringify({ project: fixture.project }) });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).claude.length > 0);
  } finally {
    await fixture.close();
  }
  assert.equal(existsSync(marker), false, "a harness CLI was started for the model list");
});
