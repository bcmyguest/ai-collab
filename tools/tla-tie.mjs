// The rules that keep code tied to its TLA+ specs, per spec/tla/MAP.json (docs/verification.md#tying-code-to-specs).
// dangerfile.ts runs them on a pull request (danger ci) and before a push (danger local).
import path from "node:path";

export const MAP_PATH = "spec/tla/MAP.json";
const MIN_OWED = 10;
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
      if (typeof entry.owed !== "string" || entry.owed.length < MIN_OWED) problems.push(`MAP entry ${entry.name} has no spec, so it must say in "owed" what the spec should cover`);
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
 * Warnings for a change: files changed in it, the subjects of its commits, and MAP.json at head and base. A mapped file
 * changed without its spec, a hotspot still owed a spec, and a fix: to mapped code that adds no switch each get one.
 */
export function reviewChange({ map, baseMap, files, subjects }) {
  const warnings = [];
  const entries = map.entries ?? [];
  const changed = new Set(files);
  const touchedAny = [];
  for (const entry of entries) {
    const touched = files.filter((file) => matches(file, entry));
    if (!touched.length) continue;
    touchedAny.push(...touched);
    if (entry.spec == null) warnings.push(`${touched.join(", ")} changed and ${entry.name} has no spec yet (${entry.owed}); add one to ${MAP_PATH} when this change is a concurrency change`);
    else if (!specFiles(entry).some((file) => changed.has(file))) warnings.push(`${touched.join(", ")} changed but ${entry.spec} did not: check that the spec still matches the code`);
  }
  const switches = (m) => new Set((m.entries ?? []).flatMap((e) => (e.switches ?? []).map((s) => `${e.name}/${s}`)));
  const before = switches(baseMap);
  const added = [...switches(map)].filter((s) => !before.has(s));
  const fixes = subjects.filter((subject) => FIX_SUBJECT.test(subject));
  if (fixes.length && touchedAny.length && !added.length) warnings.push(`${fixes.map((f) => `"${f}"`).join(", ")} changes ${[...new Set(touchedAny)].join(", ")} and adds no switch to ${MAP_PATH}: a concurrency fix needs a spec switch that reproduces the bug in TLC`);
  return warnings;
}
