// The session pad: write and read, the section cap, the refusal of runner sections and of another session's pad,
// the session_pad MCP tool, and the per-session opt-out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { padFile, padText, readPad, updatePad, PAD_SECTION_MAX } from "../lib/pad.ts";
import { readOwned, writeOwned } from "../lib/sessions/registry.ts";
import { toolClient } from "../lib/tool-api.ts";
import { tempDir } from "./helpers/tmp.mjs";

const LABEL = "aabbccddeeff0123";
const OTHER = "0011223344556677";

function setup(t) {
  const stateDir = tempDir(t, "ai-collab-pad-");
  return { stateDir, project: "demo", peer: "claude", session: LABEL };
}

test("updatePad writes the pad beside the registry and readPad reads it back", (t) => {
  const cfg = setup(t);
  const pad = updatePad(cfg, { label: LABEL, sections: { objective: "ship the pad", plan: "land it" } });
  const file = join(cfg.stateDir, "demo", "pads", `claude#${LABEL}.json`);
  assert.equal(padFile(cfg, `claude#${LABEL}`), file);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), pad);
  assert.equal(pad.v, 1);
  assert.equal(pad.address, `claude#${LABEL}`);
  assert.equal(pad.objective, "ship the pad");
  const again = updatePad(cfg, { label: LABEL, sections: { facts: "node 24 only", plan: "" } });
  assert.equal(again.objective, "ship the pad", "an unmentioned section keeps its value");
  assert.equal(again.facts, "node 24 only");
  assert.equal(again.plan, "", '"" clears a section');
  const read = readPad(cfg, `claude#${LABEL}`);
  assert.equal(read.facts, "node 24 only");
  const text = padText(read);
  assert.match(text, /## Objective\nship the pad/);
  assert.match(text, /## Facts and decisions\nnode 24 only/);
  assert.ok(!text.includes("## Remaining plan"), "an empty section is not injected");
  assert.equal(padText(readPad(cfg, `claude#${OTHER}`)), "", "no pad, no text");
});

test("a corrupt pad reads as missing", (t) => {
  const cfg = setup(t);
  const file = padFile(cfg, `claude#${LABEL}`);
  mkdirSync(join(cfg.stateDir, "demo", "pads"), { recursive: true });
  writeFileSync(file, "{ half written");
  assert.equal(readPad(cfg, `claude#${LABEL}`), null);
});

test("a section over the cap is refused", (t) => {
  const cfg = setup(t);
  assert.throws(() => updatePad(cfg, { label: LABEL, sections: { objective: "z".repeat(PAD_SECTION_MAX + 1) } }), /2000/);
  assert.equal(readPad(cfg, `claude#${LABEL}`), null, "the refused write left nothing behind");
  updatePad(cfg, { label: LABEL, sections: { objective: "z".repeat(PAD_SECTION_MAX) } });
  assert.equal(readPad(cfg, `claude#${LABEL}`).objective.length, PAD_SECTION_MAX);
});

test("the runner-owned sections are refused", (t) => {
  const cfg = setup(t);
  assert.throws(() => updatePad(cfg, { label: LABEL, sections: { changes: "edited lib/pad.ts" } }), /written by the runner/);
  assert.throws(() => updatePad(cfg, { label: LABEL, sections: { verification: "npm test passed" } }), /written by the runner/);
  assert.throws(() => updatePad(cfg, { label: LABEL, sections: { objective: "ok", changes: "x" } }), /written by the runner/);
  assert.equal(readPad(cfg, `claude#${LABEL}`), null, "the refused write left nothing behind");
});

test("another session's pad is refused", (t) => {
  const cfg = setup(t);
  assert.throws(() => updatePad(cfg, { label: OTHER, sections: { objective: "not mine" } }), /its own pad/);
  assert.throws(() => updatePad(cfg, { label: "", sections: { objective: "not mine" } }), /its own pad/);
  assert.throws(() => padFile(cfg, "claude#nothex"), /invalid session address/);
  assert.equal(readPad(cfg, "claude#nothex"), null, "a malformed address reads as missing, never throws");
});

// The MCP surface: the tool reads and writes only the caller's own pad, and a pad-off session is refused.
function mcp(t) {
  const { stateDir } = setup(t);
  const env = {
    PATH: process.env.PATH, HOME: os.tmpdir(), AI_COLLAB_URL: "http://127.0.0.1:9", AI_COLLAB_PROJECT: "demo",
    AI_COLLAB_PEER: "claude", AI_COLLAB_STATE_DIR: stateDir,
  };
  return { stateDir, client: toolClient({ env, cwd: os.tmpdir(), host: "" }) };
}
const call = (client, name, args) => client.callTool(name, args);

test("session_pad reads and updates through the MCP surface", async (t) => {
  const { client } = mcp(t);
  const empty = await call(client, "session_pad", { session: LABEL });
  assert.equal(empty.pad.objective, "");
  assert.deepEqual(Object.keys(empty.pad).sort(), ["address", "changes", "constraints", "dead_ends", "facts", "objective", "plan", "updatedAt", "verification"]);
  const written = await call(client, "session_pad", { session: LABEL, objective: "roadmap stage 3", dead_ends: "do not touch land.ts" });
  assert.equal(written.pad.objective, "roadmap stage 3");
  assert.equal(written.pad.dead_ends, "do not touch land.ts");
  const read = (await call(client, "session_pad", { session: LABEL })).pad;
  assert.equal(read.objective, "roadmap stage 3");
  assert.equal(read.plan, "");
});

test("session_pad refuses runner sections and oversized sections", async (t) => {
  const { stateDir, client } = mcp(t);
  await assert.rejects(() => call(client, "session_pad", { session: LABEL, changes: "runner work" }), /written by the runner/);
  await assert.rejects(() => call(client, "session_pad", { session: LABEL, verification: "done" }), /written by the runner/);
  await assert.rejects(() => call(client, "session_pad", { session: LABEL, objective: "z".repeat(PAD_SECTION_MAX + 1) }), /the cap is 2000/);
  assert.equal(readPad({ stateDir, project: "demo", peer: "claude" }, `claude#${LABEL}`), null, "a refused tool call wrote nothing");
});

test("a session that started with the pad off cannot use the tool", async (t) => {
  const { stateDir, client } = mcp(t);
  writeOwned({ stateDir, project: "demo", peer: "claude", session: LABEL }, { label: LABEL, status: "running", padOff: true });
  assert.equal(readOwned({ stateDir, project: "demo", peer: "claude" }, LABEL).padOff, true);
  await assert.rejects(() => call(client, "session_pad", { session: LABEL }), /started with the pad off/);
  await assert.rejects(() => call(client, "session_pad", { session: LABEL, objective: "x" }), /started with the pad off/);
});
