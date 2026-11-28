// Danger (https://danger.systems/js/): spec-mapped code changes stay tied to their TLA+ specs (docs/verification.md#tying-code-to-specs).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { danger, fail, schedule, warn } from "danger";
import { checkMap, MAP_PATH, reviewChange } from "./tools/tla-tie.mjs";

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
// danger local lists base...head, main's own commits too when the branch is behind, so subjects come from base..head.
const subjects = () => execFileSync("git", ["log", "--no-merges", "--format=%s", `${danger.git.base}..${danger.git.head}`], { encoding: "utf8" }).split("\n").filter(Boolean);

async function run() {
  const map = JSON.parse(read(MAP_PATH) ?? '{"entries":[]}');
  const patch = await danger.git.JSONPatchForFile(MAP_PATH);
  const baseMap = patch ? patch.before ?? { entries: [] } : map;
  for (const problem of checkMap(map, read)) fail(`tla-tie: ${problem}`);
  const files = [...danger.git.modified_files, ...danger.git.created_files, ...danger.git.deleted_files];
  for (const warning of reviewChange({ map, baseMap, files, subjects: subjects() })) warn(`tla-tie: ${warning}`);
}

// Danger evaluates the dangerfile as a script and waits only for scheduled work, so top-level await does not apply.
// oxlint-disable-next-line unicorn/prefer-top-level-await
schedule(run());
