/**
 * Editable Harness² surfaces for a project (docs/harness-improvement.md): system prompt, file memory,
 * tool guidance, skills and deterministic helper scripts under `<stateDir>/<project>/harness-surface/`.
 * Memory is an OKF bundle (Open Knowledge Format v0.3): `memory/index.md` catalogs one-fact-per-file
 * concepts whose YAML frontmatter requires only `type`. SessionStart injects a capped note; SYSTEM.md /
 * memory / tool-guidance.md edits take effect on the next UserPromptSubmit (and on the next start).
 * Regenerating notes never invents content beyond stubs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isValidName } from "./config.ts";
import { writeFileAtomic } from "./store.ts";

export const SURFACE_DIR = "harness-surface";
export const SURFACE_TAG = "ai-collab-harness";
export const ALWAYS_ON = ["SYSTEM.md", "memory/index.md", "tool-guidance.md"] as const;
export type AlwaysOnFile = (typeof ALWAYS_ON)[number];

export const SURFACE_NOTE_MAX = 4_000;
export const ALWAYS_ON_NOTE_MAX = 2_400;
export const FILE_MAX_CHARS = 12_000;
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;
// OKF reserves index.md and log.md at any level: they organize a bundle, they are not concepts.
const MEMORY_CONCEPT = /^memory\/(?!index\.md$|log\.md$)([a-z0-9][a-z0-9_-]*)\.md$/;

const STUBS = {
  "SYSTEM.md": "<!-- c1: project system prompt overlay. Edits apply on the next turn. -->\n",
  "memory/index.md": "---\nokf_version: \"0.3\"\ntitle: Project memory\ndescription: Durable project facts as OKF concepts, one verified fact per file.\n---\n\n<!-- c3: durable project facts. memory/ is an OKF bundle: one fact per file as memory/<name>.md with YAML frontmatter whose only required key is type; add title, description, tags, sources, verified or stale_after when they help. Keep this index current: * [Title](file.md) - one-line summary. -->\n",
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

/** Frontmatter is structure, not content: an index whose body is only the stub comment reads as empty. */
function stripFrontmatter(text: string): string {
  const block = /^---\n[\s\S]*?\n---\n?/.exec(text);
  return block ? text.slice(block[0].length) : text;
}

/** True when the body has operator/agent content beyond the HTML-comment stub and any frontmatter block. */
export function hasContent(text: string): boolean {
  const body = stripFrontmatter(text);
  return Boolean(body.trim()) && !isCommentOnly(body);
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
 * memory concepts (memory/index.md, memory/log.md, memory/<name>.md), skills/<name>/SKILL.md
 * and scripts/<name>.mjs.
 */
export function normalizeSurfacePath(rel: string): string | null {
  const raw = rel.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!raw || raw.startsWith("/") || raw.split("/").includes("..")) return null;
  if ((ALWAYS_ON as readonly string[]).includes(raw)) return raw;
  if (raw === "memory/log.md" || MEMORY_CONCEPT.test(raw)) return raw;
  const skill = /^skills\/([a-z0-9][a-z0-9_-]*)\/SKILL\.md$/.exec(raw);
  if (skill && NAME_RE.test(skill[1])) return raw;
  const script = /^scripts\/([a-z0-9][a-z0-9_-]*)\.mjs$/.exec(raw);
  if (script && NAME_RE.test(script[1])) return raw;
  return null;
}

/**
 * The OKF concept rule for memory files: a memory/<name>.md must open with a YAML frontmatter block
 * whose `type` is non-empty (OKF v0.3 §4.1). "" when the path is not a memory concept or the body conforms.
 */
export function memoryConceptError(rel: string, content: string): string {
  if (!MEMORY_CONCEPT.test(rel)) return "";
  const block = /^---\n([\s\S]*?)\n---(\n|$)/.exec(content);
  if (!block) return `${rel} needs an OKF frontmatter block between --- lines; type is the only required key`;
  if (!/^type:\s*\S+/m.test(block[1])) return `${rel} frontmatter needs a non-empty type (OKF v0.3)`;
  return "";
}

function frontField(body: string, key: string): string {
  const block = /^---\n([\s\S]*?)\n---/.exec(body);
  const m = block && new RegExp(`^${key}:\\s*(.+)$`, "m").exec(block[1]);
  return m ? m[1].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1") : "";
}

/** Memory concepts under root: memory/<name>.md files whose frontmatter has a type; index and log are not concepts. */
function memoryConcepts(root: string): Array<{ path: string; title: string; description: string }> {
  let names: string[];
  try { names = readdirSync(join(root, "memory")).sort(); } catch { return []; }
  const out: Array<{ path: string; title: string; description: string }> = [];
  for (const name of names) {
    const path = `memory/${name}`;
    if (!MEMORY_CONCEPT.test(path)) continue;
    const body = readFile(root, path);
    if (!frontField(body, "type")) continue;
    out.push({ path, title: frontField(body, "title") || name.replace(/\.md$/, ""), description: frontField(body, "description") });
  }
  return out;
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

/** Writes one surface file (creates parents). Caps length; memory concepts must carry OKF frontmatter. */
export function writeSurfaceFile(stateDir: string, project: string, rel: string, content: string): { path: string; bytes: number } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  if (typeof content !== "string") return { error: "content must be a string" };
  const conceptError = memoryConceptError(path, content);
  if (conceptError) return { error: conceptError };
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
  memory: Array<{ path: string; title: string; description: string }>;
  skills: string[];
  scripts: string[];
};

/** Inventory for list: always-on flags, memory concepts, skill and script names. */
export function listSurface(stateDir: string, project: string): SurfaceList {
  const dir = ensureSurface(stateDir, project);
  return {
    dir,
    alwaysOn: ALWAYS_ON.map((path) => ({ path, empty: !hasContent(readFile(dir, path)) })),
    memory: memoryConcepts(dir),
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

/** The Memory section: the OKF index body (when filled) plus one line per concept file. */
function memorySection(root: string): string {
  const index = readFile(root, "memory/index.md");
  const concepts = memoryConcepts(root).map((c) => `- ${c.title} (${c.path})${c.description ? `: ${c.description}` : ""}`);
  return section("Memory (memory/: OKF bundle, one fact per file)", [hasContent(index) ? index.trim() : "", concepts.join("\n")].filter(Boolean).join("\n\n"));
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
    memorySection(root),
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
    memorySection(root),
    section("Tool guidance", hasContent(readFile(root, "tool-guidance.md")) ? readFile(root, "tool-guidance.md") : ""),
    skills.length ? `## Skills\n${skills.join("\n")}` : "",
    scripts.length ? `## Scripts\n${scripts.join("\n")}` : "",
  ];
  return buildNote(parts, SURFACE_NOTE_MAX);
}
