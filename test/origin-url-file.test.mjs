import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { loadConfig, originUrlFromFile } from "../lib/config.ts";
import { tempDir } from "./helpers/tmp.mjs";

const realGit = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();

function repo(dir, name) {
  const root = path.join(dir, name);
  execFileSync(realGit, ["init", "-q", root]);
  return root;
}

function gitOrigin(root) {
  try {
    return execFileSync(realGit, ["config", "--local", "--get", "remote.origin.url"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

test("originUrlFromFile reads what git config --local reports", () => {
  const dir = tempDir({ after }, "ai-collab-origin-file-");
  const cases = {
    scp: "[remote \"origin\"]\n\turl = git@github.com:acme/one.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n",
    https: "[remote \"upstream\"]\n\turl = https://example.com/up.git\n[remote \"origin\"]\n\turl = https://github.com/acme/two.git\n",
    comment: "[remote \"origin\"] ; the main remote\n\tURL = https://github.com/acme/three.git # trailing\n",
    legacy: "[remote.origin]\n\turl = https://github.com/acme/four.git\n",
    last: "[remote \"origin\"]\n\turl = https://github.com/acme/old.git\n\turl = https://github.com/acme/new.git\n",
    none: "[remote \"other\"]\n\turl = https://github.com/acme/other.git\n",
  };
  for (const [name, text] of Object.entries(cases)) {
    const root = repo(dir, name);
    appendFileSync(path.join(root, ".git", "config"), text);
    assert.equal(originUrlFromFile(root), gitOrigin(root), name);
  }
  assert.equal(originUrlFromFile(path.join(dir, "scp", "sub", "dir")), "git@github.com:acme/one.git");
  assert.equal(originUrlFromFile(dir), "");
});

test("originUrlFromFile leaves includes, quoting and a .git file to git", () => {
  const dir = tempDir({ after }, "ai-collab-origin-file-");
  const include = repo(dir, "include");
  appendFileSync(path.join(include, ".git", "config"), "[include]\n\tpath = extra\n");
  assert.equal(originUrlFromFile(include), undefined);
  const quoted = repo(dir, "quoted");
  appendFileSync(path.join(quoted, ".git", "config"), "[remote \"origin\"]\n\turl = \"https://github.com/acme/q.git\"\n");
  assert.equal(originUrlFromFile(quoted), undefined);
  const outer = repo(dir, "outer");
  const sub = path.join(outer, "sub");
  mkdirSync(sub);
  writeFileSync(path.join(sub, ".git"), "gitdir: ../.git/modules/sub\n");
  assert.equal(originUrlFromFile(sub), undefined);
});

test("loadConfig resolves an auto-joined repo without spawning git", (t) => {
  const dir = tempDir({ after }, "ai-collab-origin-file-");
  const config = path.join(dir, ".config", "ai-collab");
  mkdirSync(config, { recursive: true });
  const registered = repo(dir, "registered");
  execFileSync(realGit, ["-C", registered, "remote", "add", "origin", "https://github.com/acme/registered.git"]);
  const joined = repo(dir, "joined");
  execFileSync(realGit, ["-C", joined, "remote", "add", "origin", "git@github.com:acme/joined.git"]);
  writeFileSync(path.join(config, "projects.json"), JSON.stringify([{ root: registered, project: "registered" }]));
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ url: "http://127.0.0.1:9", peers: "claude" }));
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "git.log");
  mkdirSync(bin);
  writeFileSync(log, "");
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${realGit}' "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}:${savedPath}`;
  t.after(() => { process.env.PATH = savedPath; });

  const cfg = loadConfig({ HOME: dir, AI_COLLAB_STATE_DIR: path.join(dir, "state") }, { cwd: joined, host: "claude" });
  assert.match(cfg.project, /^joined-[0-9a-f]{12}$/);
  assert.equal(readFileSync(log, "utf8"), "");
});
