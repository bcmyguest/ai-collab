#!/usr/bin/env node
/** Opens a PR reverting what a release shipped (its commits since the previous tag) onto main; release.yml runs it when the post-release smoke fails. */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const RELEASE_COMMIT = /^chore\(release\): /;
const BASE = "main";

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const git = (cwd, ...args) => run("git", args, cwd);

/** The release's commits newest first, without the version-bump commit, and the branch and PR that revert them. */
export function revertPlan(cwd, tag) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`${tag} is not vX.Y.Z`);
  let prev;
  try {
    prev = git(cwd, "describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", `${tag}^`);
  } catch {
    throw new Error(`no release tag before ${tag}: revert by hand`);
  }
  const commits = git(cwd, "log", "--no-merges", "--format=%H %s", `${prev}..${tag}`)
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ sha: line.slice(0, 40), subject: line.slice(41) }))
    .filter((c) => !RELEASE_COMMIT.test(c.subject));
  if (!commits.length) throw new Error(`${prev}..${tag} has no commits besides the release commit`);
  return { tag, prev, base: BASE, branch: `revert-${tag}`, title: `revert: ${tag} (post-release smoke failed)`, commits };
}

export function prBody(plan, runUrl = "") {
  return [
    `The post-release smoke of ${plan.tag} failed${runUrl ? ` (${runUrl})` : ""}. This reverts every commit ${plan.tag} shipped after ${plan.prev}:`,
    "",
    ...plan.commits.map((c) => `- ${c.sha.slice(0, 7)} ${c.subject}`),
    "",
    "Merging it lets prepare-release.yml cut a patch release. Drop a revert from this branch when that commit is not the cause.",
    "",
    ...plan.commits.map((c) => `This reverts commit ${c.sha}.`),
  ].join("\n");
}

export function describePlan(plan) {
  return [
    `revert ${plan.tag}: ${plan.commits.length} commit(s) after ${plan.prev}, newest first, onto origin/${plan.base}`,
    ...plan.commits.map((c) => `  ${c.sha.slice(0, 7)} ${c.subject}`),
    `git push --force origin HEAD:refs/heads/${plan.branch}`,
    `gh pr create --base ${plan.base} --head ${plan.branch} --title "${plan.title}"`,
  ].join("\n");
}

/** Commits the revert on its own branch, pushes that branch (never main) and opens the PR; a rerun with the PR open does nothing. */
export function openRevertPr(cwd, plan, { dryRun = false, runUrl = "", log = console.log } = {}) {
  log(describePlan(plan));
  if (dryRun) return { opened: false, dryRun: true };
  const open = run("gh", ["pr", "list", "--head", plan.branch, "--base", plan.base, "--state", "open", "--json", "url", "--jq", ".[].url"], cwd);
  if (open) {
    log(`already open: ${open}`);
    return { opened: false, url: open };
  }
  git(cwd, "switch", "-C", plan.branch, `origin/${plan.base}`);
  try {
    git(cwd, "revert", "--no-commit", ...plan.commits.map((c) => c.sha));
  } catch (err) {
    git(cwd, "revert", "--abort");
    throw new Error(`revert of ${plan.tag} conflicts with origin/${plan.base}; revert by hand: ${err.stderr || err.message}`);
  }
  const body = prBody(plan, runUrl);
  git(cwd, "commit", "-m", plan.title, "-m", body);
  git(cwd, "push", "--force", "origin", `HEAD:refs/heads/${plan.branch}`);
  const url = run("gh", ["pr", "create", "--base", plan.base, "--head", plan.branch, "--title", plan.title, "--body", body], cwd);
  log(url);
  return { opened: true, url };
}

function main(argv) {
  const dryRun = argv.includes("--dry-run");
  const tag = argv.find((a) => !a.startsWith("--"));
  if (!tag) {
    console.error("usage: node tools/release-revert.mjs <vX.Y.Z> [--dry-run]");
    return 2;
  }
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId } = process.env;
  const runUrl = server && repo && runId ? `${server}/${repo}/actions/runs/${runId}` : "";
  try {
    openRevertPr(process.cwd(), revertPlan(process.cwd(), tag), { dryRun, runUrl });
    return 0;
  } catch (err) {
    console.error(`::error::${err.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
