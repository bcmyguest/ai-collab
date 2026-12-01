/** `ai-collab harness-surface ...`: list, ensure, read or write the project's Harness² surface files. */
import {
  ensureSurface,
  listSurface,
  readSurfaceFile,
  writeSurfaceFile,
} from "./harness-surface.ts";
import type { Cfg } from "./messaging.ts";

type Writer = { write: (chunk: string) => void };

const USAGE = `usage: ai-collab harness-surface <list|ensure|read|write> [path] [content|-]
  list                 show always-on files, memory concepts, skills and scripts for this project
  ensure               create stub SYSTEM.md, memory/index.md, tool-guidance.md, skills/, scripts/
  read <path>          print one surface file (SYSTEM.md, memory/index.md, memory/<name>.md,
                       tool-guidance.md, skills/<name>/SKILL.md, scripts/<name>.mjs)
  write <path> [text|-]
                       write a surface file (stdin when text is - or omitted with a pipe);
                       memory/<name>.md is an OKF concept and needs frontmatter with a type
Edits to SYSTEM.md apply on the next agent turn.`;

const HELP_FLAGS = ["--help", "-h"];

export async function harnessSurfaceCli(argv: string[], { env, cfg, out, err, readStdin }: {
  env: NodeJS.ProcessEnv; cfg: Cfg; out: Writer; err: Writer; readStdin?: () => Promise<string>;
}): Promise<number> {
  const [sub = "list", ...rest] = argv;
  if (sub === "help" || HELP_FLAGS.includes(sub) || rest.some((a) => HELP_FLAGS.includes(a))) {
    out.write(`${USAGE}\n`);
    return 0;
  }
  if (!cfg.project || !cfg.stateDir) {
    err.write("ai-collab: harness-surface: AI_COLLAB_PROJECT is not set and no project matches this folder\n");
    return 2;
  }
  try {
    if (sub === "list" || sub === "ensure") {
      if (rest.length) { err.write(`ai-collab: ${USAGE}\n`); return 1; }
      if (sub === "ensure") ensureSurface(cfg.stateDir, cfg.project);
      const info = listSurface(cfg.stateDir, cfg.project);
      out.write(`${JSON.stringify(info, null, 2)}\n`);
      return 0;
    }
    if (sub === "read") {
      const [path, ...extra] = rest;
      if (!path || extra.length) { err.write("ai-collab: usage: harness-surface read <path>\n"); return 1; }
      const result = readSurfaceFile(cfg.stateDir, cfg.project, path);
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
      const result = writeSurfaceFile(cfg.stateDir, cfg.project, path, content);
      if ("error" in result) { err.write(`ai-collab: harness-surface: ${result.error}\n`); return 1; }
      out.write(`wrote ${result.path} (${result.bytes} bytes); takes effect on the next turn\n`);
      return 0;
    }
    err.write(`ai-collab: harness-surface: unknown command "${sub}"\n${USAGE}\n`);
    return 1;
  } catch (e) {
    err.write(`ai-collab: harness-surface: ${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
}
