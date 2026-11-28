// A project-chat post that @mentions a running session reaches that session's turn once (docs/messaging.md "Who a
// broadcast wakes"): the broadcast it takes and the direct copy the UI adds for its session chat are the same post.
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { claimInbox } from "../lib/messaging.ts";
import { recordSession } from "../lib/sessions/registry.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const base = "http://127.0.0.1:8795";

{
  test("an @session tag in the project chat reaches that session once", async (t) => {
    const fake = await startFakeNtfy();
    t.after(() => fake.close());
    const home = tempDir(t, "ai-collab-mention-once-");
    const env = { ...peerEnv(fake, { peer: "operator", stateDir: path.join(home, "state"), AI_COLLAB_PEERS: "claude,codex" }), HOME: home, AI_COLLAB_POLL_INTERVAL_MS: "0" };
    const cfg = loadConfig(env);
    const agent = { ...loadConfig({ ...env, AI_COLLAB_PEER: "codex" }), session: sessionLabel("p1") };
    await recordSession(agent, { id: "p1", cwd: home, harness: "codex", event: "SessionStart" });
    const address = `codex#${agent.session}`;
    const ui = createUi({ cfg, env, control: async () => ({ status: "woken" }), start: async () => ({ status: "starting" }) });
    t.after(() => ui.close());
    const body = `@${address} run the checks`;
    const res = await ui.handle(new Request(`${base}/api/send`, {
      method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ target: "all", body }),
    }), "send");
    assert.equal(res.status, 201, await res.clone().text());
    await res.json();
    const got = await claimInbox(agent, { limit: 20 });
    assert.deepEqual(got.map((m) => m.body), [body], `delivered: ${JSON.stringify(got.map((m) => ({ id: m.id, to: m.to, mentionedIn: m.mentionedIn })))}`);
  });
}
