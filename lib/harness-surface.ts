/**
 * Editable Harness² surfaces for a project (docs/harness-improvement.md), at standard paths inside
 * the project root: `AGENTS.local.md` (system overlay), `.temmo/memory/` (OKF bundle),
 * `.temmo/tool-guidance.md`, `.temmo/scripts/` and `.agents/skills/`. A repo not yet moved by setup keeps
 * them under `.ai-collab/` (names.ts repoDir). Memory is an OKF
 * bundle (Open Knowledge Format v0.3): `memory/index.md` catalogs one-fact-per-file concepts whose
 * YAML frontmatter requires only `type`. SessionStart injects a capped note; overlay, memory and
 * tool-guidance edits take effect on the next UserPromptSubmit (and on the next start).
 * Regenerating notes never invents content beyond stubs.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { repoDir } from "./names.ts";
import { writeFileAtomic } from "./store.ts";

export const SURFACE_TAG = "temmo-harness";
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

// The surface is project knowledge: commit it. Runtime artifacts stay local, in these defaults.
// surface-log.jsonl is ignored because the reflector appends to it on the deployed host: a tracked,
// always-dirty file would make auto-deploy skip its pull.
const GITIGNORE_DEFAULT = "# temmo surface defaults: runtime history and the edit log stay local; the rest is project knowledge — commit it.\n.history/\nsurface-log.jsonl\n";

/**
 * The surface edit log (MemPro's evaluation log, docs/harness-improvement.md): one JSON line per
 * edit or verdict, appended on every write. Edits record op/path/by/note; reflector verdicts record
 * op="verdict" with the path, verdict and evidence, so an edit accumulates hit/miss evidence.
 */
export const SURFACE_LOG = "surface-log.jsonl";
export type SurfaceLogEntry = { t: number; op: string; path: string; by?: string; note?: string; verdict?: string; evidence?: string };
/** Log ops that record an edit (as opposed to a verdict about one). */
export const SURFACE_EDIT_OPS = new Set(["write", "memory_add", "memory_edit", "restore"]);
/** Previous bodies kept per surface file under .history/. */
const HISTORY_KEEP = 20;

/** Appends one line to the surface edit log; a failed append never fails the edit it records. */
export function logSurfaceEdit(root: string, entry: SurfaceLogEntry): void {
  if (!root) return;
  try {
    mkdirSync(repoDir(root), { recursive: true, mode: 0o700 });
    appendFileSync(join(repoDir(root), SURFACE_LOG), `${JSON.stringify(entry)}\n`);
  } catch { /* the log is evidence when it can be */ }
}

/** The last `limit` log entries, oldest first; unreadable lines are skipped. */
export function readSurfaceLog(root: string, limit = 50): SurfaceLogEntry[] {
  let text = "";
  try { text = readFileSync(join(repoDir(root), SURFACE_LOG), "utf8"); } catch { return []; }
  const entries = text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => { try { return JSON.parse(line) as SurfaceLogEntry; } catch { return null; } })
    .filter((e): e is SurfaceLogEntry => e !== null && Number.isSafeInteger(e.t) && typeof e.op === "string");
  return entries.slice(-limit);
}

/** The last `limit` edit entries (verdicts excluded), oldest first: what the reflector asks to judge. */
export function recentSurfaceEdits(root: string, limit = 5): SurfaceLogEntry[] {
  return readSurfaceLog(root, 500).filter((e) => SURFACE_EDIT_OPS.has(e.op)).slice(-limit);
}

function historyDir(root: string, rel: string): string {
  return join(repoDir(root), ".history", rel.replace(/\//g, "__"));
}

// Keeps the previous body under .history/<path>/<epoch-ms>-<nnn>.<ext>; the fixed-width counter keeps
// names lexicographically ordered by time even within one millisecond. Newest HISTORY_KEEP kept.
// A body that is only the stub comment is not worth keeping.
function archiveSurfaceFile(root: string, rel: string): string | null {
  let body: string;
  try { body = readFileSync(surfacePath(root, rel), "utf8"); } catch { return null; }
  if (!hasContent(body)) return null;
  const dir = historyDir(root, rel);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ext = /\.[a-z0-9]+$/i.exec(rel)?.[0] ?? "";
  let name = `${Date.now()}-000${ext}`;
  for (let n = 1; existsSync(join(dir, name)); n++) name = `${Date.now()}-${String(n).padStart(3, "0")}${ext}`;
  writeFileSync(join(dir, name), body);
  try {
    const all = readdirSync(dir).sort();
    for (const stale of all.slice(0, Math.max(0, all.length - HISTORY_KEEP))) rmSync(join(dir, stale), { force: true });
  } catch { /* pruning is best effort */ }
  return name;
}

/** Archived versions of one surface file, newest first: [{id, bytes}]. */
export function listSurfaceHistory(root: string, rel: string): { path: string; versions: Array<{ id: string; bytes: number }> } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  let names: string[];
  try { names = readdirSync(historyDir(root, path)); } catch { names = []; }
  const versions = names
    .filter((name) => /^\d+-\d{3}(\.[a-z0-9]+)?$/.test(name))
    .sort()
    .reverse()
    .map((id) => ({ id, bytes: (() => { try { return statSync(join(historyDir(root, path), id)).size; } catch { return 0; } })() }));
  return { path, versions };
}

/** Puts one archived version back: the current body is archived first, and the log records the restore. */
export function restoreSurfaceFile(root: string, rel: string, id: string): { path: string; bytes: number; from: string } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  if (!/^\d+-\d{3}(\.[a-z0-9]+)?$/.test(String(id ?? ""))) return { error: `unknown history id "${id}"` };
  let content: string;
  try { content = readFileSync(join(historyDir(root, path), id), "utf8"); } catch { return { error: `no archived version "${id}" of ${path}` }; }
  const written = writeSurfaceFile(root, path, content, { op: "restore", note: `restored from ${id}` });
  if ("error" in written) return written;
  return { path, bytes: written.bytes, from: id };
}

/** Absolute path of one surface file: skills live under `.agents/`, the rest under `.temmo/` (or the old `.ai-collab/`). */
export function surfacePath(root: string, rel: string): string {
  if (rel === "AGENTS.local.md") return join(root, rel);
  if (rel.startsWith("skills/")) return join(root, ".agents", rel);
  return join(repoDir(root), rel);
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

/** Creates the surface directories, stub files and the default .gitignore when missing; never overwrites. */
export function ensureSurface(root: string): string {
  if (!root) throw new Error("harness-surface needs a project root");
  mkdirSync(join(repoDir(root), "memory"), { recursive: true, mode: 0o700 });
  mkdirSync(join(repoDir(root), "scripts"), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, ".agents", "skills"), { recursive: true, mode: 0o700 });
  const gitignore = join(repoDir(root), ".gitignore");
  if (!existsSync(gitignore)) writeFileSync(gitignore, GITIGNORE_DEFAULT);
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
  try { names = readdirSync(join(repoDir(root), "memory")).sort(); } catch { return []; }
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
  const dir = join(repoDir(root), "scripts");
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

/**
 * Writes one surface file (creates parents). Caps length; memory concepts must carry OKF frontmatter.
 * The previous body is archived under .history/ and the edit appended to the surface log, so any
 * write is comparable and restorable (opts.op names the operation for callers like restore).
 */
export function writeSurfaceFile(root: string, rel: string, content: string, opts: { by?: string; note?: string; op?: string } = {}): { path: string; bytes: number } | { error: string } {
  const path = normalizeSurfacePath(rel);
  if (!path) return { error: `"${rel}" is not on the harness surface` };
  if (typeof content !== "string") return { error: "content must be a string" };
  const conceptError = memoryConceptError(path, content);
  if (conceptError) return { error: conceptError };
  if (content.length > FILE_MAX_CHARS) return { error: `content exceeds ${FILE_MAX_CHARS} characters` };
  ensureSurface(root);
  archiveSurfaceFile(root, path);
  const file = surfacePath(root, path);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const body = content.endsWith("\n") ? content : `${content}\n`;
  writeFileAtomic(file, body);
  logSurfaceEdit(root, { t: Date.now(), op: opts.op || "write", path, ...(opts.by ? { by: opts.by } : {}), ...(opts.note ? { note: opts.note } : {}) });
  return { path, bytes: Buffer.byteLength(body) };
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
 * Files one memory fact as an OKF concept (`.temmo/memory/<name>.md`) and adds its index line,
 * so an agent can record a fact without hand-writing frontmatter. Fails when the concept exists.
 */
export function memoryAdd(root: string, { name, text, type = "Note", title = "", description = "", by = "" }: {
  name: string; text: string; type?: string; title?: string; description?: string; by?: string;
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
  logSurfaceEdit(root, { t: Date.now(), op: "memory_add", path, ...(by ? { by } : {}), note: factTitle });
  return { path, bytes: Buffer.byteLength(content), index: indexFact(root, name, factTitle, desc) ? "updated" : "unchanged" };
}

/**
 * Edits an existing memory concept in place: new body and/or frontmatter fields (omitted fields keep
 * their value) and refreshes its index line. Fails when the concept does not exist — use memory_add.
 */
export function memoryEdit(root: string, { name, text, type, title, description, by = "" }: {
  name: string; text?: string; type?: string; title?: string; description?: string; by?: string;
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
  archiveSurfaceFile(root, path);
  writeFileAtomic(surfacePath(root, path), content);
  logSurfaceEdit(root, { t: Date.now(), op: "memory_edit", path, ...(by ? { by } : {}), note: nextTitle });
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
  return section(`Memory (${basename(repoDir(root))}/memory: OKF bundle, one fact per file)`, [prose, concepts.join("\n")].filter(Boolean).join("\n\n"));
}

function buildNote(root: string, parts: string[], max: number): string {
  const dir = basename(repoDir(root));
  const open = `<${SURFACE_TAG}>\nHarness surface for this project (advisory overlays): system AGENTS.local.md, memory ${dir}/memory/ (file a fact: harness_surface action=memory_add), guidance ${dir}/tool-guidance.md, skills .agents/skills/, scripts ${dir}/scripts/.`;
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
  return Boolean(root) && (existsSync(repoDir(root)) || existsSync(join(root, ".agents")) || existsSync(surfacePath(root, "AGENTS.local.md")));
}

/** Always-on bodies only (for UserPromptSubmit so mid-session AGENTS.local.md edits land). */
export function surfaceAlwaysOnNote(root: string): string {
  if (!surfaceExists(root)) return "";
  const parts = [
    section("System", hasContent(readFile(root, "AGENTS.local.md")) ? readFile(root, "AGENTS.local.md") : ""),
    memorySection(root),
    section("Tool guidance", hasContent(readFile(root, "tool-guidance.md")) ? readFile(root, "tool-guidance.md") : ""),
  ];
  return buildNote(root, parts, ALWAYS_ON_NOTE_MAX);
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
    return `- ${name}: ${desc} (run: node ${join(repoDir(root), "scripts", name)})`;
  });
  const parts = [
    section("System", hasContent(readFile(root, "AGENTS.local.md")) ? readFile(root, "AGENTS.local.md") : ""),
    memorySection(root),
    section("Tool guidance", hasContent(readFile(root, "tool-guidance.md")) ? readFile(root, "tool-guidance.md") : ""),
    skills.length ? `## Skills\n${skills.join("\n")}` : "",
    scripts.length ? `## Scripts\n${scripts.join("\n")}` : "",
  ];
  return buildNote(root, parts, SURFACE_NOTE_MAX);
}
