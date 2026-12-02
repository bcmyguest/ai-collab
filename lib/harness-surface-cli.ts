/** `ai-collab harness-surface ...`: list, ensure, read or write the project's Harness² surface files. */
import {
  ensureSurface,
  listSurface,
  listSurfaceHistory,
  memoryAdd,
  memoryEdit,
  readSurfaceFile,
  readSurfaceLog,
  restoreSurfaceFile,
  writeSurfaceFile,
} from "./harness-surface.ts";
import type { Cfg } from "./messaging.ts";

type Writer = { write: (chunk: string) => void };

const USAGE = `usage: ai-collab harness-surface <list|ensure|read|write|memory-add|memory-edit|history|restore|log> [args]
  list                 show always-on files, memory concepts, skills and scripts for this project
  ensure               create stubs (AGENTS.local.md, .ai-collab/memory|scripts, .agents/skills)
  read <path>          print one surface file (AGENTS.local.md, memory/index.md, memory/<name>.md,
                       tool-guidance.md, skills/<name>/SKILL.md, scripts/<name>.mjs)
  write <path> [text|-]
                       write a surface file (stdin when text is - or omitted with a pipe);
                       memory/<name>.md is an OKF concept and needs frontmatter with a type
  memory-add <name> <text...>
                       file one memory fact (.ai-collab/memory/<name>.md) and index it
  memory-edit <name> [text...]
                       change an existing fact's body and/or fields; omitted fields keep their value
  history <path>       archived previous versions of one surface file (newest first)
  restore <path> <id>  put an archived version back (id from history); the current body is archived first
  log [limit]          the surface edit and verdict log (default last 50): who changed what, and what
                       later sessions judged of each edit
  flags: --type T --title T --description D
Edits to AGENTS.local.md apply on the next agent turn.`;

const HELP_FLAGS = ["--help", "-h"];

/** Splits ["--type", "Note", "rest..."] into flag values and the remaining words. */
function pullFlags(args: string[], names: string[]) {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const key = names.includes(args[i]) ? args[i].slice(2) : "";
    if (key && i + 1 < args.length) { flags[key] = args[++i]; continue; }
    rest.push(args[i]);
  }
  return { flags, rest };
}

export async function harnessSurfaceCli(argv: string[], { env, cfg, out, err, readStdin }: {
  env: NodeJS.ProcessEnv; cfg: Cfg; out: Writer; err: Writer; readStdin?: () => Promise<string>;
}): Promise<number> {
  const [sub = "list", ...rest] = argv;
  if (sub === "help" || HELP_FLAGS.includes(sub) || rest.some((a) => HELP_FLAGS.includes(a))) {
    out.write(`${USAGE}\n`);
    return 0;
  }
  if (!cfg.root) {
    err.write("ai-collab: harness-surface: no project root for this folder (run inside a registered or auto-joined repo)\n");
    return 2;
  }
  try {
    if (sub === "list" || sub === "ensure") {
      if (rest.length) { err.write(`ai-collab: ${USAGE}\n`); return 1; }
      if (sub === "ensure") ensureSurface(cfg.root);
      const info = listSurface(cfg.root);
      out.write(`${JSON.stringify(info, null, 2)}\n`);
      return 0;
    }
    if (sub === "read") {
      const [path, ...extra] = rest;
      if (!path || extra.length) { err.write("ai-collab: usage: harness-surface read <path>\n"); return 1; }
      const result = readSurfaceFile(cfg.root, path);
      if ("error" in result) { err.write(`ai-collab: harness-surface: ${result.error}\n`); return 1; }
      out.write(result.content.endsWith("\n") ? result.content : `${result.content}\n`);
      return 0;
    }
    if (sub === "write") {
      const [path, ...bodyParts] = rest;
      if (!path) { err.write("ai-collab: usage: harness-surface write <path> [text|-]\n"); return 1; }
      let content: string;
      if (bodyParts.length === 0 || (bodyParts.length === 1 && bodyParts[0] === "-")) {
        content = readStdin ? await readStdin() : "";
      } else content = bodyParts.join(" ");
      const result = writeSurfaceFile(cfg.root, path, content);
      if ("error" in result) { err.write(`ai-collab: harness-surface: ${result.error}\n`); return 1; }
      out.write(`wrote ${result.path} (${result.bytes} bytes); takes effect on the next turn\n`);
      return 0;
    }
    if (sub === "memory-add" || sub === "memory-edit") {
      const [name, ...tail] = rest;
      const { flags, rest: words } = pullFlags(tail, ["--type", "--title", "--description"]);
      const fields = { type: flags.type, title: flags.title, description: flags.description };
      const result = sub === "memory-add"
        ? memoryAdd(cfg.root, { name, text: words.join(" "), ...fields })
        : memoryEdit(cfg.root, { name, text: words.length ? words.join(" ") : undefined, ...fields });
      if ("error" in result) { err.write(`ai-collab: harness-surface: ${result.error}\n`); return 1; }
      out.write(`${sub === "memory-add" ? "filed" : "edited"} ${result.path} (index ${result.index}); takes effect on the next turn\n`);
      return 0;
    }
    if (sub === "history") {
      const [path, ...extra] = rest;
      if (!path || extra.length) { err.write("ai-collab: usage: harness-surface history <path>\n"); return 1; }
      const result = listSurfaceHistory(cfg.root, path);
      if ("error" in result) { err.write(`ai-collab: harness-surface: ${result.error}\n`); return 1; }
      out.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    if (sub === "restore") {
      const [path, id, ...extra] = rest;
      if (!path || !id || extra.length) { err.write("ai-collab: usage: harness-surface restore <path> <id>\n"); return 1; }
      const result = restoreSurfaceFile(cfg.root, path, id);
      if ("error" in result) { err.write(`ai-collab: harness-surface: ${result.error}\n`); return 1; }
      out.write(`restored ${result.path} from ${result.from}; takes effect on the next turn\n`);
      return 0;
    }
    if (sub === "log") {
      const limit = Number.parseInt(rest[0] ?? "50", 10);
      if (!Number.isSafeInteger(limit) || limit < 1) { err.write("ai-collab: usage: harness-surface log [limit]\n"); return 1; }
      for (const entry of readSurfaceLog(cfg.root, limit)) {
        const when = new Date(entry.t).toISOString();
        out.write(`${when} ${entry.op} ${entry.path}${entry.by ? ` by ${entry.by}` : ""}${entry.verdict ? ` → ${entry.verdict}` : ""}${entry.note ? ` (${entry.note})` : ""}${entry.evidence ? `: ${entry.evidence}` : ""}\n`);
      }
      return 0;
    }
    err.write(`ai-collab: harness-surface: unknown command "${sub}"\n${USAGE}\n`);
    return 1;
  } catch (e) {
    err.write(`ai-collab: harness-surface: ${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}
