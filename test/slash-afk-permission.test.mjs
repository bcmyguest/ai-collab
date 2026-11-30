import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { slashCommand } from "../lib/slash.ts";
import { COMMANDS, commandSupport } from "../web/lib/slash-commands.js";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";

const ORIGIN = "http://127.0.0.1:8795";
const UUID = "1eae53c4-b5cb-466d-9faa-19a821bed3d4";
const peer = { id: `claude#${sessionLabel(UUID)}`, harness: "claude", sessionId: UUID, cwd: "/tmp" };

const command = (ui, text) => ui.handle(new Request(`${ORIGIN}/api/command`, {
  method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" },
  body: JSON.stringify({ target: "all", command: text }),
}), "command");

test("/afk in any chat sets every project's AFK mode, and refuses a mode it does not know", async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const modes = [];
  const ui = createUi({ cfg: loadConfig(peerEnv(fake, { peer: "operator" })), setMode: async (cfgs, mode) => { modes.push([cfgs.length, mode]); } });
  t.after(() => ui.close());
  assert.deepEqual(await (await command(ui, "/afk quiet")).json(), { status: "succeeded", detail: "AFK quiet for 1 project." });
  assert.deepEqual(modes, [[1, "quiet"]]);
  assert.deepEqual(await (await command(ui, "/afk later")).json(), { status: "failed", detail: "Use /afk on, /afk off or /afk quiet." });
  assert.equal(modes.length, 1);
});

test("/afk is listed and supported for every harness", () => {
  assert.ok(COMMANDS.some(c => c.name === "afk"));
  for (const harness of ["claude", "codex", "cursor", "opencode"]) assert.equal(commandSupport(harness, "afk").status, "supported");
});

test("/permission on a runner-owned session reports the live mode it changed to", async () => {
  const reply = await slashCommand(peer, { name: "permission", args: "auto" }, { setPermission: async () => ({ live: "auto" }) });
  assert.deepEqual(reply, { status: "succeeded", detail: "Permission mode is now auto (auto)." });
});
