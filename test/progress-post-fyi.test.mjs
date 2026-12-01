import assert from "node:assert/strict";
import { test } from "node:test";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { runCli } from "../lib/cli.ts";
import { parseEnvelope } from "../lib/messaging.ts";

function io(env) {
  return { env, stdout: { write: () => {} }, stderr: { write: () => {} }, readStdin: async () => "" };
}

const posted = (fake, marker) => fake.state.publishes.map((p) => parseEnvelope(String(p.message))).find((m) => m?.body?.includes(marker));

// A progress note is status for the operator. One that names a harness in prose (`@pi done`) matched mentionsAgent
// and woke every idle session of that harness; as fyi it reaches them queued, at their next turn.
test("a progress post goes out fyi, so an @harness in it wakes no idle session", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice" });

  assert.equal(await runCli(["send", "all", "@bob merged PR 70 [progress]", "--progress"], io(env)), 0);
  assert.equal(posted(fake, "[progress]")?.priority, "fyi");

  assert.equal(await runCli(["send", "all", "@bob please review [answer]"], io(env)), 0);
  assert.equal(posted(fake, "[answer]")?.priority, undefined);

  assert.equal(await runCli(["send", "all", "@bob wake up [normal]", "--progress", "--priority", "normal"], io(env)), 0);
  assert.equal(posted(fake, "[normal]")?.priority, undefined);

  assert.equal(await runCli(["send", "all", "@bob now [urgent]", "--progress", "--urgent"], io(env)), 0);
  assert.equal(posted(fake, "[urgent]")?.urgent, true);
});
