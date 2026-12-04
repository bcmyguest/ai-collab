import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { listProjects } from "../lib/config.ts";
import { tempDir } from "./helpers/tmp.mjs";

const realGit = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();

// A git on PATH that logs each call and runs the real one, so the test counts the spawns listProjects makes.
function countingGit(dir) {
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "git.log");
  mkdirSync(bin);
  writeFileSync(log, "");
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${realGit}' "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  return { bin, calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean).length };
}

test("listProjects reads a repo's origin from its config file without spawning git", (t) => {
  const dir = tempDir({ after }, "ai-collab-origin-");
  const config = path.join(dir, ".config", "ai-collab");
  mkdirSync(config, { recursive: true });
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  execFileSync(realGit, ["init", "-q", repo]);
  execFileSync(realGit, ["-C", repo, "remote", "add", "origin", "https://github.com/acme/one.git"]);
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root: repo, project: "one" }]));
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ url: "http://127.0.0.1:9", peers: "claude" }));
  const env = { HOME: dir, AI_COLLAB_STATE_DIR: path.join(dir, "state") };
  const git = countingGit(dir);
  const savedPath = process.env.PATH;
  process.env.PATH = `${git.bin}:${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });

  for (let i = 0; i < 5; i++) assert.equal(listProjects(env).length, 1);
  assert.equal(git.calls(), 0);

  execFileSync(realGit, ["-C", repo, "remote", "set-url", "origin", "https://github.com/acme/two.git"]);
  listProjects(env);
  listProjects(env);
  assert.equal(git.calls(), 0);
});
