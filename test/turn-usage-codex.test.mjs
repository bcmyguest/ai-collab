// Codex usage samples: the compaction turn is role "compaction", and the model the thread runs on (its default when none
// was asked for) is carried on each sample so the turn can be priced.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { EventType } from "@ag-ui/core";
import codexAdapter, { APP_SERVER_ARGS } from "../runner/adapters/codex.ts";
import { TURN_USAGE, permissionSettings } from "../runner/contract.ts";
import { tempDir } from "./helpers/tmp.mjs";

const FAKE = fileURLToPath(new URL("./helpers/fake-codex-app-server.mjs", import.meta.url));

function setup() {
  const events = [];
  const ctx = { emit: (event) => events.push(event), log: () => {}, signal: new AbortController().signal };
  const adapter = codexAdapter({ command: { file: process.execPath, args: [FAKE, ...APP_SERVER_ARGS], version: [FAKE, "--version"] } });
  const env = { PATH: process.env.PATH, ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}), FAKE_CODEX_LOG: join(tempDir({ after }, "codex-usage-"), "fake.log") };
  const options = { project: "p", cwd: "/tmp", place: "folder", permissionMode: "auto", permission: permissionSettings("codex", "auto", "folder").settings, env };
  return { adapter, events, ctx, options };
}

const usageEvents = (events) => events.filter((e) => e.type === EventType.CUSTOM && e.name === TURN_USAGE).map((e) => e.value);

test("a default-model thread takes the model the harness reports, and its compaction is role compaction", async () => {
  const { adapter, events, ctx, options } = setup();
  try {
    const handle = await adapter.open({ ...options, model: undefined }, ctx);
    await handle.compact();
    const samples = usageEvents(events);
    assert.ok(samples.length >= 1, "compaction reports usage");
    for (const sample of samples) {
      assert.equal(sample.role, "compaction");
      assert.equal(sample.model, "gpt-fake");
    }
  } finally {
    await adapter.shutdown();
  }
});
