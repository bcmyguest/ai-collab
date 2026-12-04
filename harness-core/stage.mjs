/**
 * Harness² v2 ship-time stages (docs/harness2-v2.md step 1b, docs/adr/0001).
 * Portable core: plain node ESM, no dependencies, and nothing imported from the host
 * project's lib/, runner/ or scripts/. A host hook calls stageForCommand with the command
 * the agent is about to run, then resolveStage to load the guidance for that moment.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STAGES = new Set(["commit", "push", "pr"]);
const BUILTIN_DIR = fileURLToPath(new URL("./stages/", import.meta.url));

// A shell line becomes segments on && , || , ; , | and newlines; each segment is scanned on its own,
// so `cd x && git commit` reads as the git call it is.
function segments(cmd) {
  return String(cmd).split(/(?:&&|\|\||[;|\n])/);
}

function words(segment) {
  return segment.trim().split(/\s+/).filter(Boolean);
}

// The last path component, so /usr/bin/git and ./rtk count as git and rtk.
function base(word) {
  return word.split("/").pop();
}

// The word after `git` that is not an option: `git -C dir commit` and `git --no-pager log` both
// answer with their subcommand; -C and -c each consume a value word too.
function gitSubcommand(ws, i) {
  for (let j = i + 1; j < ws.length; j++) {
    const w = ws[j];
    if (w === "-C" || w === "-c") { j++; continue; }
    if (w.startsWith("-")) continue;
    return w;
  }
  return "";
}

/**
 * stageForCommand(cmd) -> "commit" | "push" | "pr" | null
 * Matches `git commit`, `git push` and `temmo land` (request or finish), including after
 * `cd x &&`, after `git -C <dir>` and inside a wrapper such as `rtk git ...`. `git commit-tree`,
 * `git log` and anything else return null.
 */
export function stageForCommand(cmd) {
  if (typeof cmd !== "string" || !cmd) return null;
  for (const seg of segments(cmd)) {
    const ws = words(seg);
    for (let i = 0; i < ws.length; i++) {
      const w = base(ws[i]);
      if (w === "git") {
        const sub = gitSubcommand(ws, i);
        if (sub === "commit") return "commit";
        if (sub === "push") return "push";
      } else if ((w === "temmo" || w === "ai-collab") && gitSubcommand(ws, i) === "land") {
        return "pr";
      }
    }
  }
  return null;
}

// The git root of cwd: the nearest directory holding .git (dir or worktree file), else cwd itself.
function gitRoot(cwd) {
  const start = path.resolve(cwd);
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

// The layers a stage file may come from, first hit wins.
function stagePaths(stage, { cwd, env }) {
  const root = gitRoot(cwd);
  const userDir = env.HARNESS_CONFIG_DIR || path.join(env.HOME || os.homedir(), ".config", "harness");
  return [
    path.join(root, ".harness", "stages", `${stage}.md`),
    path.join(userDir, "stages", `${stage}.md`),
    path.join(BUILTIN_DIR, `${stage}.md`),
  ];
}

/**
 * resolveStage(stage, {cwd, env}) -> {path, text} | null
 * Layering, first hit wins: <git root of cwd>/.harness/stages/<stage>.md, then
 * $HARNESS_CONFIG_DIR/stages/<stage>.md (default ~/.config/harness), then the built-in
 * harness-core/stages/<stage>.md. Unknown stage names and unreadable layers return null.
 */
export function resolveStage(stage, { cwd = process.cwd(), env = process.env } = {}) {
  if (!STAGES.has(stage)) return null;
  for (const p of stagePaths(stage, { cwd: cwd || process.cwd(), env: env || process.env })) {
    try {
      return { path: p, text: fs.readFileSync(p, "utf8") };
    } catch {
      // This layer has no file for the stage; try the next one.
    }
  }
  return null;
}
