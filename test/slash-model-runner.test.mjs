// /model on the phone: runner-owned Claude, pi and Cursor sessions switch through runner setModel; a terminal one refuses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { writeState } from "../lib/state.ts";
import { modelArg } from "../lib/slash.ts";
import { createUi } from "../web/server/ui.ts";
import { commandSupport, matchArgs } from "../web/lib/slash-commands.js";
import { listModels } from "../lib/models.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const BASE = "http://127.0.0.1:8795";
const IDS = { claude: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a61", pi: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a62", cursor: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a63", codex: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a64" };

async function phone(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "operator", AI_COLLAB_PEERS: "operator,claude,pi,cursor,codex" }));
  const calls = [];
  const ui = createUi({ cfg, runner: () => ({ async setModel(target, model) { calls.push([target, model]); return { status: 200, body: { status: "Model switched", model } }; } }) });
  t.after(() => ui.close());
  const address = (harness) => harness + "#" + sessionLabel(IDS[harness]);
  for (const harness of Object.keys(IDS)) {
    writeState(join(cfg.stateDir, cfg.project, "registry", address(harness) + ".json"), { id: address(harness), sessionId: IDS[harness], cwd: "/tmp", harness, seenAt: Date.now() });
  }
  const own = (harness, extra = {}) => writeOwned(cfg, { label: sessionLabel(IDS[harness]), address: address(harness), harness, status: "idle", model: "opus", permissionMode: "auto", ...extra });
  const send = async (harness, command) => (await ui.handle(new Request(BASE + "/api/command", {
    method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify({ target: address(harness), command }),
  }), "command")).json();
  return { ui, calls, address, own, send };
}

test("modelArg takes Claude's bare names and anthropic/<model>, refuses another provider, and passes other harnesses' names as typed", () => {
  assert.deepEqual(modelArg("claude", "sonnet"), { model: "sonnet" });
  assert.deepEqual(modelArg("claude", "claude-sonnet-5-5"), { model: "claude-sonnet-5-5" });
  assert.deepEqual(modelArg("claude", "anthropic/claude-sonnet-5-5"), { model: "claude-sonnet-5-5" });
  assert.match(modelArg("claude", "openai/gpt-6").error, /Claude takes a bare model name or anthropic\/<model>/);
  assert.match(modelArg("claude", "anthropic/").error, /Claude takes/);
  assert.match(modelArg("claude", " ").error, /Give a model/);
  assert.deepEqual(modelArg("pi", "lemonade/qwen"), { model: "lemonade/qwen" });
});

test("/model on a runner-owned Claude session reaches runner setModel with the bare name", async (t) => {
  const { calls, address, own, send } = await phone(t);
  own("claude");
  assert.deepEqual(await send("claude", "/model sonnet"), { status: "succeeded", detail: "Model is now sonnet." });
  assert.deepEqual(await send("claude", "/model anthropic/claude-sonnet-5-5"), { status: "succeeded", detail: "Model is now claude-sonnet-5-5." });
  const refused = await send("claude", "/model openai/gpt-6");
  assert.equal(refused.status, "failed");
  assert.deepEqual(calls, [[address("claude"), "sonnet"], [address("claude"), "claude-sonnet-5-5"]]);
});

test("/model on a terminal Claude session refuses: start it from ai-collab to switch models", async (t) => {
  const { calls, send } = await phone(t);
  const reply = await send("claude", "/model sonnet");
  assert.equal(reply.status, "failed");
  assert.match(reply.detail, /start it from ai-collab to switch models/);
  assert.deepEqual(calls, []);
});

test("/model reaches runner setModel for runner-owned pi and Cursor sessions; Codex stays unsupported", async (t) => {
  const { calls, address, own, send } = await phone(t);
  own("pi"); own("cursor"); own("codex");
  assert.equal((await send("pi", "/model lemonade/qwen")).status, "succeeded");
  assert.equal((await send("cursor", "/model gpt-5")).status, "succeeded");
  assert.equal((await send("codex", "/model gpt-6")).status, "unsupported");
  assert.deepEqual(calls, [[address("pi"), "lemonade/qwen"], [address("cursor"), "gpt-5"]]);
});

test("/model offers Claude's list from listModels, and pi /permission is offered for runner-owned sessions", async () => {
  const { claude } = await listModels("/nonexistent", {}, { peers: ["claude"] });
  const match = matchArgs("claude", "/model ", { models: claude });
  assert.equal(match.command.status, "partial");
  assert.deepEqual(match.options.map((option) => option.value), claude);
  assert.equal(commandSupport("pi", "permission").status, "partial");
});
