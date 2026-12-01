/**
 * Editable Harness² surfaces for a project (docs/harness-improvement.md), at standard paths inside
 * the project root: `AGENTS.local.md` (system overlay), `.ai-collab/memory/` (OKF bundle),
 * `.ai-collab/tool-guidance.md`, `.ai-collab/scripts/` and `.agents/skills/`. Memory is an OKF
 * bundle (Open Knowledge Format v0.3): `memory/index.md` catalogs one-fact-per-file concepts whose
 * YAML frontmatter requires only `type`. SessionStart injects a capped note; overlay, memory and
 * tool-guidance edits take effect on the next UserPromptSubmit (and on the next start).
 * Regenerating notes never invents content beyond stubs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./store.ts";

export const SURFACE_TAG = "ai-collab-harness";
export const ALWAYS_ON = ["AGENTS.local.md", "memory/index.md", "tool-guidance.md"] as const;
export type AlwaysOnFile = (typeof ALWAYS_ON)[number];

export const SURFACE_NOTE_MAX = 4_000;
export const ALWAYS_ON_NOTE_MAX = 2_400;
export const FILE_MAX_CHARS = 12_000;
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;
// OKF reserves index.md and log.md at any level: they organize a bundle, they are not concepts.
const MEMORY_CONCEPT = /^memory\/(?!index\.md$|log\.md$)([a-z0-9][a-z0-9_-]*)\.md$/;

const STUBS = {
  "AGENTS.local.md": "<!-- c1: project system prompt overlay. Edits apply on the next turn. -->\n",
  "memory/index.md": "---\nokf_version: \"0.3\"\ntitle: Project memory\ndescription: Durable project facts as OKF concepts, one verified fact per file.\n---\n\n<!-- c3: durable project facts. memory/ is an OKF bundle: one fact per file as memory/<name>.md with YAML frontmatter whose only required key is type; add title, description, tags, sources, verified or stale_after when they help. Keep this index current: * [Title](file.md) - one-line summary, or file a fact in one call with harness_surface action=memory_add. -->\n",
  "tool-guidance.md": "<!-- c4: tool parameter contracts and failure-avoidance tips. -->\n",
  "skills/README.md": "<!-- c6: skills as skills/<name>/SKILL.md with YAML name + description. -->\n",
  "scripts/README.md": "<!-- c7: deterministic helpers as scripts/<name>.mjs; run with node. -->\n",
} as const satisfies Record<string, string>;

/** Absolute path of one surface file: skills live under `.agents/`, the rest under `.ai-collab/`. */
export function surfacePath(root: string, rel: string): string {
  if (rel === "AGENTS.local.md") return join(root, rel);
  if (rel.startsWith("skills/")) return join(root, ".agents", rel);
  return join(root, ".ai-collab", rel);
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

/** Creates the surface directories and stub files when missing; never overwrites existing files. */
export function ensureSurface(root: string): string {
  if (!root) throw new Error("harness-surface needs a project root");
  mkdirSync(join(root, ".ai-collab", "memory"), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, ".ai-collab", "scripts"), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, ".agents", "skills"), { recursive: true, mode: 0o700 });
  for (const [rel, body] of Object.entries(STUBS)) {
    const file = surfacePath(root, rel);
    if (!existsSync(file)) writeFileAtomic(file, body);
  }
  return root;
}

/**
 * A relative path on the editable surface, or null when it escapes. Allows the always-on files
 * (AGENTS.local.md, memory/index.md, tool-guidance.md), memory concepts (memory/log.md,
 * memory/<name>.md), skills/<name>/SKILL.md and scripts/<name>.mjs.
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

function readFile(root: string, rel: string): string {
  try {
    return readFileSync(surfacePath(root, rel), "utf8");
  } catch {
    return "";
  }
}

/** Memory concepts under root: memory/<name>.md files whose frontmatter has a type; index and log are not concepts. */
function memoryConcepts(root: string): Array<{ path: string; title: string; description: string }> {
  let names: string[];
  try { names = readdirSync(join(root, ".ai-collab", "memory")).sort(); } catch { return []; }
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

/** Skill names present as skills/<name>/SKILL.md, sorted. */
export function listSkills(root: string): string[] {
  const dir = join(root, ".agents", "skills");
  try {
    return readdirSync(dir).filter((name) => NAME_RE.test(name) && existsSync(join(dir, name, "SKILL.md"))).sort();
  } catch {
    return [];
  }
}

/** Script basenames (`foo.mjs`) under scripts/, sorted. */
export function listScripts(root: string): string[] {
  const dir = join(root, ".ai-collab", "scripts");
  try {
    return readdirSync(dir).filter((name) => /^[a-z0-9][a-z0-9_-]*\.mjs$/.test(name) && statSync(join(dir, name)).isFile()).sort();
  } catch {
    return [];
  }
}

/** Reads one surface file; "" when missing. Ensures stubs exist first. */
export function readSurfaceFile(root: string, rel: string): { path: string; content: string } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  ensureSurface(root);
  return { path, content: readFile(root, path) };
}

/** Writes one surface file (creates parents). Caps length; memory concepts must carry OKF frontmatter. */
export function writeSurfaceFile(root: string, rel: string, content: string): { path: string; bytes: number } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  if (typeof content !== "string") return { error: "content must be a string" };
  const conceptError = memoryConceptError(path, content);
  if (conceptError) return { error: conceptError };
  if (content.length > FILE_MAX_CHARS) return { error: `content exceeds ${FILE_MAX_CHARS} characters` };
  ensureSurface(root);
  const file = surfacePath(root, path);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, content.endsWith("\n") ? content : `${content}\n`);
  return { path, bytes: Buffer.byteLength(content.endsWith("\n") ? content : `${content}\n`) };
}

function yamlQuote(value: string): string {
  return `"${value.replace(/"/g, "'").trim()}"`;
}

function conceptFile({ type, title, description, body }: { type: string; title: string; description: string; body: string }): string {
  return `---\ntype: ${type}\ntitle: ${yamlQuote(title)}\n${description ? `description: ${yamlQuote(description)}\n` : ""}---\n\n${body}\n`;
}

/** Body of a concept after its frontmatter block. */
function conceptBody(text: string): string {
  const block = /^---\n[\s\S]*?\n---\n?/.exec(text);
  return (block ? text.slice(block[0].length) : text).trim();
}

/** Write or replace `* [Title](name.md) - description` in memory/index.md; true when it changed. */
function upsertIndexLine(root: string, name: string, title: string, description: string): boolean {
  const current = readFile(root, "memory/index.md");
  const line = `* [${title}](${name}.md)${description ? ` - ${description}` : ""}`;
  const listed = new RegExp(`^\\* \\[[^\\]]*\\]\\(${name}\\.md\\).*$`, "m");
  const next = listed.test(current) ? current.replace(listed, line) : `${current.trimEnd()}\n${line}\n`;
  if (next === current) return false;
  writeFileAtomic(surfacePath(root, "memory/index.md"), next);
  return true;
}

/** Appends `* [Title](name.md) - description` to memory/index.md unless the concept is already listed. */
function indexFact(root: string, name: string, title: string, description: string): boolean {
  const current = readFile(root, "memory/index.md");
  if (current.includes(`(${name}.md)`)) return false;
  const line = `* [${title}](${name}.md) - ${description}`;
  const file = surfacePath(root, "memory/index.md");
  writeFileAtomic(file, current.trim() ? `${current.trimEnd()}\n${line}\n` : `${line}\n`);
  return true;
}

/**
 * Files one memory fact as an OKF concept (`.ai-collab/memory/<name>.md`) and adds its index line,
 * so an agent can record a fact without hand-writing frontmatter. Fails when the concept exists.
 */
export function memoryAdd(root: string, { name, text, type = "Note", title = "", description = "" }: {
  name: string; text: string; type?: string; title?: string; description?: string;
}): { path: string; bytes: number; index: "updated" | "unchanged" } | { error: string } {
  if (!root) return { error: "harness-surface needs a project root" };
  if (!NAME_RE.test(String(name ?? ""))) return { error: "name must be lowercase letters, digits, hyphens or underscores" };
  const body = String(text ?? "").trim();
  if (!body) return { error: "memory_add needs text: the fact itself" };
  ensureSurface(root);
  const path = `memory/${name}.md`;
  const file = surfacePath(root, path);
  if (existsSync(file)) return { error: `${path} already exists; read and write it to change the fact` };
  const factTitle = (title || name.replace(/[-_]/g, " ")).trim();
  const firstLine = body.split("\n").map((l) => l.trim()).find(Boolean) || factTitle;
  const desc = (description || firstLine).slice(0, 160);
  const content = conceptFile({ type: (type || "Note").trim(), title: factTitle, description: desc, body });
  writeFileAtomic(file, content);
  return { path, bytes: Buffer.byteLength(content), index: indexFact(root, name, factTitle, desc) ? "updated" : "unchanged" };
}

/**
 * Edits an existing memory concept in place: new body and/or frontmatter fields (omitted fields keep
 * their value) and refreshes its index line. Fails when the concept does not exist — use memory_add.
 */
export function memoryEdit(root: string, { name, text, type, title, description }: {
  name: string; text?: string; type?: string; title?: string; description?: string;
}): { path: string; bytes: number; index: "updated" | "unchanged" } | { error: string } {
  if (!root) return { error: "harness-surface needs a project root" };
  if (!NAME_RE.test(String(name ?? ""))) return { error: "name must be lowercase letters, digits, hyphens or underscores" };
  const path = `memory/${name}.md`;
  const current = readFile(root, path);
  if (!current) return { error: `${path} not found; use memory_add to file a new fact` };
  const body = text !== undefined && String(text).trim() ? String(text).trim() : conceptBody(current);
  if (!body) return { error: "memory_edit needs text or a field to change" };
  const nextType = (type || frontField(current, "type") || "Note").trim();
  const nextTitle = (title || frontField(current, "title") || name.replace(/[-_]/g, " ")).trim();
  const nextDesc = (description !== undefined ? String(description) : frontField(current, "description")).trim().slice(0, 160);
  const content = conceptFile({ type: nextType, title: nextTitle, description: nextDesc, body });
  writeFileAtomic(surfacePath(root, path), content);
  return { path, bytes: Buffer.byteLength(content), index: upsertIndexLine(root, name, nextTitle, nextDesc) ? "updated" : "unchanged" };
}

export type SurfaceList = {
  root: string;
  alwaysOn: Array<{ path: AlwaysOnFile; empty: boolean }>;
  memory: Array<{ path: string; title: string; description: string }>;
  skills: string[];
  scripts: string[];
};

/** Inventory for list (read-only): always-on flags, memory concepts, skill and script names. */
export function listSurface(root: string): SurfaceList {
  return {
    root,
    alwaysOn: ALWAYS_ON.map((path) => ({ path, empty: !hasContent(readFile(root, path)) })),
    memory: memoryConcepts(root),
    skills: listSkills(root),
    scripts: listScripts(root),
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

/** Index prose without structure: frontmatter block and HTML comments out, blank lines collapsed. */
function indexProse(text: string): string {
  return stripFrontmatter(text)
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n").filter((line) => line.trim())
    .join("\n");
}

/** The Memory section: the OKF index prose (when filled) plus one line per concept file. */
function memorySection(root: string): string {
  const index = readFile(root, "memory/index.md");
  const concepts = memoryConcepts(root).map((c) => `- ${c.title} (${c.path})${c.description ? `: ${c.description}` : ""}`);
  const prose = indexProse(index);
  return section("Memory (.ai-collab/memory: OKF bundle, one fact per file)", [prose, concepts.join("\n")].filter(Boolean).join("\n\n"));
}

function buildNote(parts: string[], max: number): string {
  const open = `<${SURFACE_TAG}>\nHarness surface for this project (advisory overlays): system AGENTS.local.md, memory .ai-collab/memory/ (file a fact: harness_surface action=memory_add), guidance .ai-collab/tool-guidance.md, skills .agents/skills/, scripts .ai-collab/scripts/.`;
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

/** True when any surface location exists; nothing is created by the note functions. */
function surfaceExists(root: string): boolean {
  return Boolean(root) && (existsSync(join(root, ".ai-collab")) || existsSync(join(root, ".agents")) || existsSync(surfacePath(root, "AGENTS.local.md")));
}

/** Always-on bodies only (for UserPromptSubmit so mid-session AGENTS.local.md edits land). */
export function surfaceAlwaysOnNote(root: string): string {
  if (!surfaceExists(root)) return "";
  const parts = [
    section("System", hasContent(readFile(root, "AGENTS.local.md")) ? readFile(root, "AGENTS.local.md") : ""),
    memorySection(root),
    section("Tool guidance", hasContent(readFile(root, "tool-guidance.md")) ? readFile(root, "tool-guidance.md") : ""),
  ];
  return buildNote(parts, ALWAYS_ON_NOTE_MAX);
}

/**
 * Full start note: always-on content plus skill and script indexes. "" when the surface is only stubs.
 */
export function surfaceNote(root: string): string {
  if (!surfaceExists(root)) return "";
  const skills = listSkills(root).map((name) => {
    const desc = skillDesc(readFile(root, `skills/${name}/SKILL.md`));
    return `- ${name}: ${desc} (read .agents/skills/${name}/SKILL.md)`;
  });
  const scripts = listScripts(root).map((name) => {
    const desc = scriptDesc(readFile(root, `scripts/${name}`));
    return `- ${name}: ${desc} (run: node ${join(root, ".ai-collab", "scripts", name)})`;
  });
  const parts = [
    section("System", hasContent(readFile(root, "AGENTS.local.md")) ? readFile(root, "AGENTS.local.md") : ""),
    memorySection(root),
    section("Tool guidance", hasContent(readFile(root, "tool-guidance.md")) ? readFile(root, "tool-guidance.md") : ""),
    skills.length ? `## Skills\n${skills.join("\n")}` : "",
    scripts.length ? `## Scripts\n${scripts.join("\n")}` : "",
  ];
  return buildNote(parts, SURFACE_NOTE_MAX);
}
