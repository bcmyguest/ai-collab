// Checks that a commit range keeps code tied to its TLA+ specs, per spec/tla/MAP.json (docs/verification.md#tying-code-to-specs).
// Usage: node tools/tla-tie.mjs [--base <ref>] [--head <ref>]; the base defaults to the merge base with origin/main.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAP_PATH = "spec/tla/MAP.json";
const MIN_REASON = 10;
// TLA: <Name>[, <Name>...] — <reason>: the change was checked against those entries and their specs still hold, or stay owed.
const LINK = /^TLA:\s*(.+?)\s+(?:—|--)\s+(\S.*)$/;
// TLA-fix: <Spec> <Switch> names the switch that reproduces the bug; TLA-fix: none — <reason> says it is not a concurrency bug.
const FIX = /^TLA-fix:\s*(?:none\s+(?:—|--)\s+(\S.*)|(\w+)\s+(\w+))\s*$/;
const FIX_SUBJECT = /^fix(\([^)]*\))?!?:/;

const matches = (file, entry) => entry.files.some((glob) => path.matchesGlob(file, glob));
const specFiles = (entry) => [entry.spec, entry.spec.replace(/\.tla$/, ".cfg")];

/** Problems with the map itself; read(file) returns a file's text at head or null. */
export function checkMap(map, read) {
  const problems = [];
  const names = new Set();
  for (const entry of map.entries ?? []) {
    if (!/^\w+$/.test(entry.name ?? "")) problems.push(`MAP entry name ${JSON.stringify(entry.name)} must be one word`);
    if (names.has(entry.name)) problems.push(`MAP entry ${entry.name} appears twice`);
    names.add(entry.name);
    if (!Array.isArray(entry.files) || !entry.files.length) problems.push(`MAP entry ${entry.name} lists no files`);
    if (entry.spec == null) {
      if (typeof entry.owed !== "string" || entry.owed.length < MIN_REASON) problems.push(`MAP entry ${entry.name} has no spec, so it must say in "owed" what the spec should cover`);
      continue;
    }
    const tla = read(entry.spec);
    const cfg = read(entry.spec.replace(/\.tla$/, ".cfg"));
    if (tla == null || cfg == null) { problems.push(`MAP entry ${entry.name}: ${entry.spec} or its .cfg is missing`); continue; }
    const constants = /CONSTANTS?([\s\S]*?)\n\s*\n/.exec(tla)?.[1] ?? "";
    for (const name of entry.switches ?? []) {
      if (!new RegExp(`\\b${name}\\b`).test(constants)) problems.push(`MAP entry ${entry.name}: switch ${name} is not a CONSTANT of ${entry.spec}`);
      if (!new RegExp(`^\\s*${name}\\s*=\\s*TRUE\\s*$`, "m").test(cfg)) problems.push(`MAP entry ${entry.name}: ${name} must be TRUE in the .cfg`);
    }
    if (entry.trace != null && (read(entry.trace) == null || read(entry.spec.replace(/\.tla$/, "Trace.tla")) == null)) problems.push(`MAP entry ${entry.name}: trace test ${entry.trace} or its Trace.tla is missing`);
  }
  return problems;
}

/**
 * Problems with a commit range. commits: [{ sha, message, files }] oldest first; map and baseMap: MAP.json at head and base.
 * A mapped file's change needs its spec changed in the range or a TLA trailer naming the entry; a fix commit touching
 * a mapped file needs a TLA-fix trailer naming a switch new in the range, or "none" with a reason.
 */
export function checkRange({ map, baseMap, commits }) {
  const problems = [];
  const entries = map.entries ?? [];
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const changed = new Set(commits.flatMap((c) => c.files));
  const linked = new Set();
  for (const commit of commits) {
    for (const line of commit.message.split("\n")) {
      const link = LINK.exec(line.trim());
      if (!link) continue;
      const short = commit.sha.slice(0, 8);
      if (link[2].length < MIN_REASON) problems.push(`${short}: the TLA trailer's reason is too short`);
      for (const name of link[1].split(",").map((s) => s.trim())) {
        if (!byName.has(name)) problems.push(`${short}: TLA trailer names ${name}, which is not in ${MAP_PATH}`);
        else linked.add(name);
      }
    }
  }
  for (const entry of entries) {
    const touched = [...changed].filter((file) => matches(file, entry));
    if (!touched.length || linked.has(entry.name)) continue;
    if (entry.spec != null && specFiles(entry).some((file) => changed.has(file))) continue;
    problems.push(entry.spec != null
      ? `${touched.join(", ")} changed but ${entry.spec} did not: update the spec, or add "TLA: ${entry.name} — <why it still holds>" to a commit`
      : `${touched.join(", ")} changed and ${entry.name} has no spec yet (${entry.owed}): add one to ${MAP_PATH}, or add "TLA: ${entry.name} — <why none is needed for this change>" to a commit`);
  }
  const oldSwitches = new Set((baseMap.entries ?? []).flatMap((e) => (e.switches ?? []).map((s) => `${e.name}/${s}`)));
  for (const commit of commits) {
    const subject = commit.message.split("\n")[0];
    if (!FIX_SUBJECT.test(subject) || !commit.files.some((file) => entries.some((entry) => matches(file, entry)))) continue;
    const short = commit.sha.slice(0, 8);
    const fixes = commit.message.split("\n").map((line) => FIX.exec(line.trim())).filter(Boolean);
    if (!fixes.length) {
      problems.push(`${short} "${subject}" fixes mapped code: add "TLA-fix: <Spec> <Switch>" for the switch that reproduces the bug in TLC, or "TLA-fix: none — <why it is not a concurrency bug>"`);
      continue;
    }
    for (const fix of fixes) {
      if (fix[1] !== undefined) {
        if (fix[1].length < MIN_REASON) problems.push(`${short}: the TLA-fix reason is too short`);
        continue;
      }
      const entry = byName.get(fix[2]);
      if (!entry?.switches?.includes(fix[3])) problems.push(`${short}: TLA-fix names ${fix[2]} ${fix[3]}, which is not a switch in ${MAP_PATH}`);
      else if (oldSwitches.has(`${fix[2]}/${fix[3]}`)) problems.push(`${short}: switch ${fix[2]} ${fix[3]} predates this change; a new bug needs a new switch`);
    }
  }
  return problems;
}

function git(args, cwd, stderr = "inherit") {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", stderr] });
}

// A missing file at a ref is expected (a new map, a deleted spec), so its error stays quiet.
function gitOr(args, cwd, fallback) {
  try { return git(args, cwd, "ignore"); } catch { return fallback; }
}

/** Reads the range from git in cwd and returns every problem. */
export function checkRepo({ cwd = process.cwd(), base, head = "HEAD" } = {}) {
  const from = base ?? git(["merge-base", "origin/main", head], cwd).trim();
  const read = (ref, file) => gitOr(["show", `${ref}:${file}`], cwd, null);
  const parse = (text) => (text == null ? { entries: [] } : JSON.parse(text));
  const map = parse(read(head, MAP_PATH));
  const baseMap = parse(read(from, MAP_PATH));
  const commits = git(["rev-list", "--no-merges", "--reverse", `${from}..${head}`], cwd).split("\n").filter(Boolean).map((sha) => ({
    sha,
    message: git(["show", "-s", "--format=%B", sha], cwd),
    files: git(["diff-tree", "--no-commit-id", "--name-only", "-r", sha], cwd).split("\n").filter(Boolean),
  }));
  return [...checkMap(map, (file) => read(head, file)), ...checkRange({ map, baseMap, commits })];
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const cwd = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const problems = checkRepo({ cwd, base: arg("--base"), head: arg("--head") ?? "HEAD" });
  for (const problem of problems) console.log(`tla-tie: ${problem}`);
  if (!problems.length) console.log("tla-tie: ok");
  process.exitCode = problems.length ? 1 : 0;
}
