// /permission speaks runner modes for every harness, keeps Claude's names as aliases, and refuses host full-access in runner words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionLabel } from "../lib/config.ts";
import { slashCommand } from "../lib/slash.ts";
import { commandSupport } from "../web/lib/slash-commands.js";

const UUID = "1eae53c4-b5cb-466d-9faa-19a821bed3d4";
const peer = { id: `claude#${sessionLabel(UUID)}`, harness: "claude", sessionId: UUID, cwd: "/tmp" };
const live = async (_p, mode) => ({ live: mode });

test("/permission takes runner modes and auto-afk, maps Claude's names onto them, and answers in runner names", async () => {
  const seen = [];
  const setPermission = async (_p, mode) => { seen.push(mode); return { live: mode }; };
  for (const args of ["supervised", "accept-edits", "auto", "auto-afk", "default", "acceptEdits"]) await slashCommand(peer, { name: "permission", args }, { setPermission });
  assert.deepEqual(seen, ["supervised", "accept-edits", "auto", "auto-afk", "supervised", "accept-edits"]);
  assert.deepEqual(await slashCommand(peer, { name: "permission", args: "auto" }, { setPermission: live }), { status: "succeeded", detail: "Permission mode is now auto." });
  assert.deepEqual(await slashCommand(peer, { name: "permission", args: "acceptEdits" }, { setPermission: live }), { status: "succeeded", detail: "Permission mode is now accept-edits." });
  const bad = await slashCommand(peer, { name: "permission", args: "dontAsk" }, { setPermission });
  assert.equal(bad.status, "failed");
  assert.match(bad.detail, /^\/permission takes supervised, accept-edits, auto, full-access, auto-afk /);
  assert.equal(seen.length, 6, "a refused value reaches no store");
});

test("/permission full-access runs only in OpenShell, whichever name asks for it", async () => {
  for (const args of ["full-access", "bypassPermissions"]) {
    const host = await slashCommand(peer, { name: "permission", args }, { setPermission: live });
    assert.deepEqual(host, { status: "failed", detail: "full-access runs only in OpenShell; set AI_COLLAB_ALLOW_HOST_AGENT=1 to allow it on the host" });
  }
  const boxed = await slashCommand({ ...peer, place: "openshell" }, { name: "permission", args: "bypassPermissions" }, { setPermission: live });
  assert.deepEqual(boxed, { status: "succeeded", detail: "Permission mode is now full-access." });
});

test("/permission reaches runner-owned Codex and OpenCode sessions; Cursor refuses it", async () => {
  const codex = { ...peer, id: `codex#${sessionLabel(UUID)}`, harness: "codex" };
  assert.deepEqual(await slashCommand(codex, { name: "permission", args: "accept-edits" }, { setPermission: live }), { status: "succeeded", detail: "Permission mode is now accept-edits." });
  for (const harness of ["codex", "opencode"]) assert.equal(commandSupport(harness, "permission").status, "partial");
  assert.equal(commandSupport("cursor", "permission").status, "unsupported");
  assert.match(commandSupport("claude", "permission").reason, /full-access runs only in OpenShell/);
});
