/**
 * Editable Harness² surfaces for a project (docs/harness-improvement.md): system prompt, file memory,
 * tool guidance, skills and deterministic helper scripts under `<stateDir>/<project>/harness-surface/`.
 * SessionStart injects a capped note; SYSTEM.md / memory.md / tool-guidance.md edits take effect on the
 * next UserPromptSubmit (and on the next start). Regenerating notes never invents content beyond stubs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isValidName } from "./config.ts";
import { writeFileAtomic } from "./store.ts";

export const SURFACE_DIR = "harness-surface";
export const SURFACE_TAG = "ai-collab-harness";
export const ALWAYS_ON = ["SYSTEM.md", "memory.md", "tool-guidance.md"] as const;
export type AlwaysOnFile = (typeof ALWAYS_ON)[number];

export const SURFACE_NOTE_MAX = 4_000;
export const ALWAYS_ON_NOTE_MAX = 2_400;
export const FILE_MAX_CHARS = 12_000;
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;

const STUBS = {
  "SYSTEM.md": "<!-- c1: project system prompt overlay. Edits apply on the next turn. -->\n",
  "memory.md": "<!-- c3: durable project facts. Keep verified conventions here. -->\n",
  "tool-guidance.md": "<!-- c4: tool parameter contracts and failure-avoidance tips. -->\n",
  "skills/README.md": "<!-- c6: skills as skills/<name>/SKILL.md with YAML name + description. -->\n",
  "scripts/README.md": "<!-- c7: deterministic helpers as scripts/<name>.mjs; run with node. -->\n",
} as const satisfies Record<string, string>;

/** Root directory for one project's editable harness surface. */
export function surfaceDir(stateDir: string, project: string): string {
  return join(stateDir, project, SURFACE_DIR);
}

function isCommentOnly(text: string): boolean {
  return text.split("\n").every((line) => {
    const t = line.trim();
    return !t || t.startsWith("<!--") || t.endsWith("-->") || /^<!--.*-->$/.test(t);
  });
}

/** True when the body has operator/agent content beyond the HTML-comment stub. */
export function hasContent(text: string): boolean {
  return Boolean(text.trim()) && !isCommentOnly(text);
}

/** Creates the surface directory and stub files when missing; never overwrites existing files. */
export function ensureSurface(stateDir: string, project: string): string {
  if (!stateDir || !isValidName(project)) throw new Error("harness-surface needs a project");
  const root = surfaceDir(stateDir, project);
  mkdirSync(join(root, "skills"), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, "scripts"), { recursive: true, mode: 0o700 });
  for (const [rel, body] of Object.entries(STUBS)) {
    const file = join(root, rel);
    if (!existsSync(file)) writeFileAtomic(file, body);
  }
  return root;
}

/**
 * A relative path on the editable surface, or null when it escapes. Allows always-on files,
 * skills/<name>/SKILL.md and scripts/<name>.mjs.
 */
export function normalizeSurfacePath(rel: string): string | null {
  const raw = rel.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!raw || raw.startsWith("/") || raw.split("/").includes("..")) return null;
  if ((ALWAYS_ON as readonly string[]).includes(raw)) return raw;
  const skill = /^skills\/([a-z0-9][a-z0-9_-]*)\/SKILL\.md$/.exec(raw);
  if (skill && NAME_RE.test(skill[1])) return raw;
  const script = /^scripts\/([a-z0-9][a-z0-9_-]*)\.mjs$/.exec(raw);
  if (script && NAME_RE.test(script[1])) return raw;
  return null;
}

function readFile(root: string, rel: string): string {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch {
    return "";
  }
}

/** Skill names present as skills/<name>/SKILL.md, sorted. */
export function listSkills(stateDir: string, project: string): string[] {
  const dir = join(surfaceDir(stateDir, project), "skills");
  try {
    return readdirSync(dir).filter((name) => NAME_RE.test(name) && existsSync(join(dir, name, "SKILL.md"))).sort();
  } catch {
    return [];
  }
}

/** Script basenames (`foo.mjs`) under scripts/, sorted. */
export function listScripts(stateDir: string, project: string): string[] {
  const dir = join(surfaceDir(stateDir, project), "scripts");
  try {
    return readdirSync(dir).filter((name) => /^[a-z0-9][a-z0-9_-]*\.mjs$/.test(name) && statSync(join(dir, name)).isFile()).sort();
  } catch {
    return [];
  }
}

/** Reads one surface file; "" when missing. Ensures stubs exist first. */
export function readSurfaceFile(stateDir: string, project: string, rel: string): { path: string; content: string } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  ensureSurface(stateDir, project);
  return { path, content: readFile(surfaceDir(stateDir, project), path) };
}

/** Writes one surface file (creates parents). Caps length. */
export function writeSurfaceFile(stateDir: string, project: string, rel: string, content: string): { path: string; bytes: number } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  if (typeof content !== "string") return { error: "content must be a string" };
  if (content.length > FILE_MAX_CHARS) return { error: `content exceeds ${FILE_MAX_CHARS} characters` };
  const root = ensureSurface(stateDir, project);
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, content.endsWith("\n") ? content : `${content}\n`);
  return { path, bytes: Buffer.byteLength(content.endsWith("\n") ? content : `${content}\n`) };
}

export type SurfaceList = {
  dir: string;
  alwaysOn: Array<{ path: AlwaysOnFile; empty: boolean }>;
  skills: string[];
  scripts: string[];
};

/** Inventory for list: always-on flags, skill and script names. */
export function listSurface(stateDir: string, project: string): SurfaceList {
  const dir = ensureSurface(stateDir, project);
  return {
    dir,
    alwaysOn: ALWAYS_ON.map((path) => ({ path, empty: !hasContent(readFile(dir, path)) })),
    skills: listSkills(stateDir, project),
    scripts: listScripts(stateDir, project),
  };
}

function skillDesc(body: string): string {
  const m = /^description:\s*(.+)$/m.exec(body.slice(0, 600));
  return m ? m[1].trim() : "(no description)";
}

function scriptDesc(body: string): string {
  const line = body.split("\n").map((l) => l.trim()).find((l) => l.startsWith("//") || l.startsWith("*") || l.startsWith("#"));
  return line ? line.replace(/^\/\/\s*|^#\s*|\*\s*/g, "").trim() : "(helper)";
}

function section(title: string, body: string): string {
  const text = body.trim();
  return text ? `## ${title}\n${text}` : "";
}

function buildNote(parts: string[], max: number): string {
  const open = `<${SURFACE_TAG}>\nHarness surface for this project (system, memory, tool guidance, skills, scripts). Advisory overlays.`;
  const close = `</${SURFACE_TAG}>`;
  const kept: string[] = [];
  let used = open.length + close.length + 2;
  for (const part of parts.filter(Boolean)) {
    if (used + part.length + 2 > max) {
      const room = max - used - 20;
      if (room > 40) kept.push(`${part.slice(0, room)}\n…`);
      break;
    }
    kept.push(part);
    used += part.length + 2;
  }
  return kept.length ? `\n\n${open}\n${kept.join("\n\n")}\n${close}` : "";
}

/** Always-on bodies only (for UserPromptSubmit so mid-session SYSTEM.md edits land). */
export function surfaceAlwaysOnNote(stateDir: string, project: string): string {
  if (!stateDir || !isValidName(project)) return "";
  const root = surfaceDir(stateDir, project);
  if (!existsSync(root)) return "";
  const parts = [
    section("System", hasContent(readFile(root, "SYSTEM.md")) ? readFile(root, "SYSTEM.md") : ""),
    section("Memory", hasContent(readFile(root, "memory.md")) ? readFile(root, "memory.md") : ""),
    section("Tool guidance", hasContent(readFile(root, "tool-guidance.md")) ? readFile(root, "tool-guidance.md") : ""),
  ];
  return buildNote(parts, ALWAYS_ON_NOTE_MAX);
}

/**
 * Full start note: always-on content plus skill and script indexes. "" when the surface is only stubs.
 */
export function surfaceNote(stateDir: string, project: string): string {
  if (!stateDir || !isValidName(project)) return "";
  const root = surfaceDir(stateDir, project);
  if (!existsSync(root)) return "";
  const skills = listSkills(stateDir, project).map((name) => {
    const desc = skillDesc(readFile(root, `skills/${name}/SKILL.md`));
    return `- ${name}: ${desc} (read skills/${name}/SKILL.md)`;
  });
  const scripts = listScripts(stateDir, project).map((name) => {
    const desc = scriptDesc(readFile(root, `scripts/${name}`));
    return `- ${name}: ${desc} (run: node <state>/…/scripts/${name})`;
  });
  const parts = [
    section("System", hasContent(readFile(root, "SYSTEM.md")) ? readFile(root, "SYSTEM.md") : ""),
    section("Memory", hasContent(readFile(root, "memory.md")) ? readFile(root, "memory.md") : ""),
    section("Tool guidance", hasContent(readFile(root, "tool-guidance.md")) ? readFile(root, "tool-guidance.md") : ""),
    skills.length ? `## Skills\n${skills.join("\n")}` : "",
    scripts.length ? `## Scripts\n${scripts.join("\n")}` : "",
  ];
  return buildNote(parts, SURFACE_NOTE_MAX);
}
