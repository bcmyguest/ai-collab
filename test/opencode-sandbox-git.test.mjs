// An OpenCode sandbox gets the host's git like Claude's and Codex's, so a sandboxed agent can commit (the image has none).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import openCodeAdapter from "../runner/adapters/opencode.ts";
import { TOOL_ENV } from "../runner/adapters/cli-sandbox.ts";
import { opencodeSandboxName } from "../lib/sandbox.ts";
import { tempDir } from "./helpers/tmp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPENSHELL = path.join(HERE, "helpers", "fake-openshell-forward.mjs");
const SERVE = path.join(HERE, "helpers", "fake-opencode-serve.mjs");
for (const file of [OPENSHELL, SERVE, path.join(HERE, "helpers", "fake-openshell.mjs")]) chmodSync(file, 0o755);
const BOX = opencodeSandboxName("demo");

function lab() {
  const home = tempDir({ after }, "ai-collab-opencode-git-");
  const root = path.join(home, "repo");
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "host.txt"), "host\n");
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), '{"provider":{}}\n');
  const node = path.join(home, "node", "bin", "node");
  mkdirSync(path.dirname(node), { recursive: true });
  writeFileSync(node, "#!/bin/sh\necho fake-node\n", { mode: 0o755 });
  mkdirSync(path.join(home, "git-core"), { recursive: true });
  writeFileSync(path.join(home, "git-core", "git-helper"), "#!/bin/sh\n", { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, "state"), AI_COLLAB_OPENSHELL_BIN: OPENSHELL, AI_COLLAB_OPENCODE_BIN: SERVE,
    AI_COLLAB_BUILDER_NODE: node, AI_COLLAB_BUILDER_GIT_CORE: path.join(home, "git-core"),
    FAKE_OPENSHELL_LOG: path.join(home, "openshell.log"), FAKE_OPENSHELL_STATE: path.join(home, "openshell.json"),
  };
  return { home, root, env };
}

test("an OpenCode sandbox gets git and git-core, and its server runs with them on PATH", async () => {
  const t = lab();
  const adapter = openCodeAdapter({ env: t.env });
  const handle = await adapter.open({ project: "demo", cwd: t.root, place: "openshell", permissionMode: "full-access", permission: { autoReply: ["*"] }, model: "halogen/x", env: t.env },
    { emit: () => {}, log: () => {}, signal: new AbortController().signal });
  try {
    const box = (...rest) => path.join(t.home, "sandboxes", BOX, ...rest);
    for (const file of ["bin/git", "git-core/git-helper", ".toolchain"]) assert.ok(existsSync(box("tools", file)), `tools/${file}`);
    // The clone is a real repo the uploaded git reads.
    assert.equal(execFileSync(box("tools", "bin", "git"), ["-C", box("work", "repo"), "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim(), "main");
    const serve = readFileSync(t.env.FAKE_OPENSHELL_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
      .find((argv) => argv.includes("exec") && argv.some((a) => String(a).includes(" serve ")));
    assert.ok(serve, "the serve exec is logged");
    for (const [key, value] of Object.entries(TOOL_ENV)) assert.ok(serve.includes(`${key}=${value}`), `serve env ${key}`);
  } finally {
    await handle.close?.();
  }
});
