import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startSession } from "../lib/sessions/launch.ts";
import { tempDir } from "./helpers/tmp.mjs";

// `opencode run` takes its session folder from PWD; an inherited PWD put tagged sessions outside the project.
test("startSession sets PWD to the start folder, replacing an inherited one", async (t) => {
  const root = tempDir(t, "start-pwd-root-");
  const home = tempDir(t, "start-pwd-home-");
  const bin = tempDir(t, "start-pwd-bin-");
  mkdirSync(join(home, ".config", "ai-collab"), { recursive: true });
  writeFileSync(join(home, ".config", "ai-collab", "projects.json"), JSON.stringify([{ root, project: "demo", url: "http://127.0.0.1:9", peers: "opencode" }]));
  writeFileSync(join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
  const env = { HOME: home, PATH: `${bin}:${process.env.PATH}`, AI_COLLAB_STATE_DIR: join(home, "state"), PWD: "/inherited" };
  let options;
  const run = (_file, _args, opts) => {
    options = opts;
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit("exit", 0, null));
    return child;
  };
  await startSession({ project: "demo", stateDir: env.AI_COLLAB_STATE_DIR }, { harness: "opencode", prompt: "continue", env, run, waitMs: 50 });
  assert.equal(options.cwd, root);
  assert.equal(options.env.PWD, root);
});
