// The per-repo folder moved from .ai-collab to .temmo (docs/rename.md): readers fall back to the old folder while
// only it exists, the new one wins when both do, and setup moves an untracked old folder once.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { repoDir } from "../lib/names.ts";
import { readSurfaceFile, surfaceNote, writeSurfaceFile } from "../lib/harness-surface.ts";
import { projectTeamsDir, readTeamFiles } from "../lib/catalog/team-files.ts";
import { missionPath } from "../lib/factory-tick.ts";
import { basePolicy } from "../lib/merge-sweep.ts";
import { migrateRepoDirs } from "../lib/rename-migration.ts";
import { setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
const put = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const root = () => tempDir({ after }, "temmo-repo-dir-");

test("repoDir is .temmo with no folder, .ai-collab while only it exists, and .temmo when both exist", () => {
  const dir = root();
  assert.equal(repoDir(dir), path.join(dir, ".temmo"));
  mkdirSync(path.join(dir, ".ai-collab"));
  assert.equal(repoDir(dir), path.join(dir, ".ai-collab"));
  mkdirSync(path.join(dir, ".temmo"));
  assert.equal(repoDir(dir), path.join(dir, ".temmo"));
});

test("a repo with only .ai-collab keeps its surface, teams and factory config, and writes stay there", () => {
  const dir = root();
  put(path.join(dir, ".ai-collab", "tool-guidance.md"), "- old guidance\n");
  put(path.join(dir, ".ai-collab", "teams", "duo", "team.dot"), "digraph duo {}\n");
  put(path.join(dir, ".ai-collab", "factory", "factory.json"), JSON.stringify({ mission: "docs/VISION.md" }));
  assert.equal(readSurfaceFile(dir, "tool-guidance.md").content, "- old guidance\n");
  assert.match(surfaceNote(dir), /- old guidance/);
  assert.match(surfaceNote(dir), /guidance \.ai-collab\/tool-guidance\.md/);
  assert.deepEqual(readTeamFiles(projectTeamsDir(dir)).map((team) => team.name), ["duo"]);
  assert.equal(missionPath(dir), "docs/VISION.md");
  assert.ok(!("error" in writeSurfaceFile(dir, "memory/index.md", "---\nokf_version: \"0.3\"\n---\n\nfacts\n")));
  assert.ok(existsSync(path.join(dir, ".ai-collab", "memory", "index.md")));
  assert.equal(existsSync(path.join(dir, ".temmo")), false, "an unmoved repo is not split across two folders");
});

test("when .temmo and .ai-collab both exist, .temmo wins for every reader", () => {
  const dir = root();
  put(path.join(dir, ".ai-collab", "tool-guidance.md"), "- old guidance\n");
  put(path.join(dir, ".ai-collab", "teams", "old", "team.dot"), "digraph old {}\n");
  put(path.join(dir, ".ai-collab", "factory", "factory.json"), JSON.stringify({ mission: "OLD.md" }));
  put(path.join(dir, ".temmo", "tool-guidance.md"), "- new guidance\n");
  put(path.join(dir, ".temmo", "teams", "new", "team.dot"), "digraph new {}\n");
  put(path.join(dir, ".temmo", "factory", "factory.json"), JSON.stringify({ mission: "NEW.md" }));
  assert.equal(readSurfaceFile(dir, "tool-guidance.md").content, "- new guidance\n");
  assert.match(surfaceNote(dir), /guidance \.temmo\/tool-guidance\.md/);
  assert.doesNotMatch(surfaceNote(dir), /old guidance/);
  assert.deepEqual(readTeamFiles(projectTeamsDir(dir)).map((team) => team.name), ["new"]);
  assert.equal(missionPath(dir), "NEW.md");
});

function policyRun(paths) {
  const shown = [];
  const run = async (file, argv) => {
    if (argv[0] !== "show") return { status: 0, stdout: "", stderr: "" };
    shown.push(argv[1]);
    return paths.includes(argv[1].replace("origin/main:", "")) ? { status: 0, stdout: POLICY, stderr: "" } : { status: 128, stdout: "", stderr: "fatal: path does not exist" };
  };
  return { run, shown };
}

test("the merge policy comes from .temmo on main, else from the old .ai-collab path, else the sweep refuses", async () => {
  const old = policyRun([".ai-collab/factory/merge-policy.json"]);
  assert.equal((await basePolicy(old.run, "/repo")).mode, "shadow");
  assert.deepEqual(old.shown, ["origin/main:.temmo/factory/merge-policy.json", "origin/main:.ai-collab/factory/merge-policy.json"]);
  const both = policyRun([".temmo/factory/merge-policy.json", ".ai-collab/factory/merge-policy.json"]);
  await basePolicy(both.run, "/repo");
  assert.deepEqual(both.shown, ["origin/main:.temmo/factory/merge-policy.json"]);
  await assert.rejects(basePolicy(policyRun([]).run, "/repo"), /no merge policy at origin\/main:\.temmo\/factory\/merge-policy\.json/);
});

const realRun = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { code: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
};
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });

test("setup's repo move: an untracked .ai-collab moves to .temmo once, links the old name and keeps the link out of git status", () => {
  const dir = root();
  git(dir, "init", "-q");
  put(path.join(dir, ".ai-collab", "memory", "index.md"), "facts\n");
  assert.deepEqual(migrateRepoDirs([dir], realRun), [`moved ${path.join(dir, ".ai-collab")} to ${path.join(dir, ".temmo")} and linked the old path`]);
  assert.ok(lstatSync(path.join(dir, ".ai-collab")).isSymbolicLink());
  assert.equal(readlinkSync(path.join(dir, ".ai-collab")), ".temmo");
  assert.equal(readFileSync(path.join(dir, ".temmo", "memory", "index.md"), "utf8"), "facts\n");
  // A session started before the rename still reads the old path.
  assert.equal(readFileSync(path.join(dir, ".ai-collab", "memory", "index.md"), "utf8"), "facts\n");
  assert.doesNotMatch(git(dir, "status", "--porcelain"), /\.ai-collab/);
  assert.match(git(dir, "status", "--porcelain", "--untracked-files=all"), /\.temmo\/memory\/index\.md/);
  assert.deepEqual(migrateRepoDirs([dir], realRun), [], "a rerun changes nothing");
  assert.equal(readFileSync(path.join(dir, ".git", "info", "exclude"), "utf8").split("\n").filter((line) => line === "/.ai-collab").length, 1);
});

test("setup's repo move leaves a tracked .ai-collab and a repo with both folders alone, and says what to do", () => {
  const tracked = root();
  git(tracked, "init", "-q");
  put(path.join(tracked, ".ai-collab", "teams", "duo", "team.dot"), "digraph duo {}\n");
  git(tracked, "add", ".ai-collab");
  git(tracked, "commit", "-qm", "teams");
  const both = root();
  mkdirSync(path.join(both, ".ai-collab"));
  mkdirSync(path.join(both, ".temmo"));
  const notes = migrateRepoDirs([tracked, both, root()], realRun);
  assert.deepEqual(notes, [
    `${path.join(tracked, ".ai-collab")} is tracked in git; run \`git -C ${tracked} mv .ai-collab .temmo\` and commit it`,
    `${path.join(both, ".ai-collab")} and ${path.join(both, ".temmo")} both exist; merge them by hand, then rerun setup`,
  ]);
  assert.ok(lstatSync(path.join(tracked, ".ai-collab")).isDirectory());
  assert.equal(existsSync(path.join(tracked, ".temmo")), false);
  assert.equal(git(tracked, "status", "--porcelain"), "");
  assert.ok(!lstatSync(path.join(both, ".ai-collab")).isSymbolicLink());
});

test("temmo setup moves a joined repo's .ai-collab folder and prints what it moved", async () => {
  const home = root();
  const repo = root();
  put(path.join(repo, ".ai-collab", "tool-guidance.md"), "- tip\n");
  put(path.join(home, ".config", "temmo", "projects.json"), JSON.stringify([{ project: "demo", root: repo }]));
  let text = "";
  const opts = { env: { HOME: home, PATH: "/bin" }, home, out: { write: (s) => { text += s; } }, run: () => ({ code: 0, stdout: "", stderr: "" }), which: () => "", turns: async () => [] };
  assert.equal(await setup(["--no-ui", "--agent", "opencode"], opts), 0);
  assert.match(text, new RegExp(`rename: moved ${path.join(repo, ".ai-collab").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} to .*\\.temmo and linked the old path`));
  assert.equal(readFileSync(path.join(repo, ".temmo", "tool-guidance.md"), "utf8"), "- tip\n");
  const before = text;
  await setup(["--no-ui", "--agent", "opencode"], opts);
  assert.doesNotMatch(text.slice(before.length), /rename:/);
});
