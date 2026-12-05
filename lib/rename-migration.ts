/**
 * The one-time move from ai-collab to temmo that setup runs (docs/rename.md): each old XDG dir moves to the new
 * name and leaves a symlink behind, and each ai-collab-<role> user unit is stopped, disabled and replaced by
 * temmo-<role> with its drop-ins. Every step is a no-op once done, so reruns change nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { LEGACY_NAME, LEGACY_REPO_DIR, NAME, PRODUCT, REPO_DIR, SERVICE_ROLES, legacyServiceName, renamedDirs, serviceName, unitsDir } from "./names.ts";

type Run = (cmd: string, args: string[]) => { code: number; stdout: string; stderr: string };

/** Moves one dir, also across filesystems. */
function move(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); return; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error; }
  fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
  fs.rmSync(from, { recursive: true, force: true });
}

/**
 * Moves ~/.config, ~/.local/state and ~/.local/share ai-collab to temmo and links each old path to its new one.
 * Sessions started before the rename keep reading the old paths, so the link is the step that must not fail.
 */
export function migrateDirs(env: NodeJS.ProcessEnv): string[] {
  const notes: string[] = [];
  for (const { from, to } of renamedDirs(env)) {
    let stat: fs.Stats | null = null;
    try { stat = fs.lstatSync(from); } catch { continue; }
    if (stat.isSymbolicLink()) continue;
    if (!stat.isDirectory()) { notes.push(`${from} is not a directory; left alone`); continue; }
    if (fs.existsSync(to)) { notes.push(`${from} and ${to} both exist; merge them by hand, then rerun setup`); continue; }
    try {
      move(from, to);
      fs.symlinkSync(to, from, "dir");
      notes.push(`moved ${from} to ${to} and linked the old path`);
    } catch (error) {
      notes.push(`moving ${from} failed: ${(error as Error).message}`);
    }
  }
  return notes;
}

/**
 * Moves each joined repo's .ai-collab folder to .temmo, links the old name to the new one for sessions started
 * before the rename, and keeps that link out of git status through .git/info/exclude. A folder git tracks is left
 * alone: moving it would leave the checkout dirty (auto-deploy skips a dirty pull), so the note names the git mv
 * to commit. Readers fall back to .ai-collab while .temmo is absent (names.ts repoDir), so an unmoved repo works.
 */
export function migrateRepoDirs(roots: string[], run: Run): string[] {
  const notes: string[] = [];
  for (const root of [...new Set(roots)]) {
    const from = path.join(root, LEGACY_REPO_DIR);
    const to = path.join(root, REPO_DIR);
    let stat: fs.Stats | null = null;
    try { stat = fs.lstatSync(from); } catch { continue; }
    if (stat.isSymbolicLink()) continue;
    if (!stat.isDirectory()) { notes.push(`${from} is not a directory; left alone`); continue; }
    if (fs.existsSync(to)) { notes.push(`${from} and ${to} both exist; merge them by hand, then rerun setup`); continue; }
    const tracked = run("git", ["-C", root, "ls-files", "--", LEGACY_REPO_DIR]);
    if (tracked.code === 0 && tracked.stdout.trim()) {
      notes.push(`${from} is tracked in git; run \`git -C ${root} mv ${LEGACY_REPO_DIR} ${REPO_DIR}\` and commit it`);
      continue;
    }
    try {
      move(from, to);
      fs.symlinkSync(REPO_DIR, from, "dir");
      notes.push(`moved ${from} to ${to} and linked the old path`);
    } catch (error) {
      notes.push(`moving ${from} failed: ${(error as Error).message}`);
      continue;
    }
    const exclude = run("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]);
    const excludeFile = exclude.code === 0 ? exclude.stdout.trim() : "";
    if (!excludeFile) continue;
    try {
      const text = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf8") : "";
      const line = `/${LEGACY_REPO_DIR}`;
      if (!text.split("\n").includes(line)) {
        fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
        fs.appendFileSync(excludeFile, `${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`);
      }
    } catch { /* the link still works; git status lists it */ }
  }
  return notes;
}

/** An old unit or drop-in with the renamed scripts, env names, dirs and description; the checkout path is kept. */
export function renameUnitText(text: string): string {
  return text
    .replace(/AI_COLLAB_/g, "TEMMO_")
    .replace(new RegExp(`scripts/${LEGACY_NAME}-`, "g"), `scripts/${NAME}-`)
    .replace(new RegExp(`(\\.config|\\.local/state|\\.local/share)/${LEGACY_NAME}(?=/|\\s|$)`, "gm"), `$1/${NAME}`)
    .replace(/\bAI Collab\b/g, PRODUCT)
    .replace(new RegExp(`\\b${LEGACY_NAME} (deploy|setup)\\b`, "g"), `${NAME} $1`);
}

/**
 * Replaces each installed ai-collab-<role>.service (and its .service.d drop-ins) with temmo-<role>: writes the
 * new unit, stops and disables the old one, removes it, runs beforeStart, then enables and starts the new one.
 */
export function migrateUnits({ env, run, beforeStart = () => [] }: { env: NodeJS.ProcessEnv; run: Run; beforeStart?: () => string[] }): string[] {
  const dir = unitsDir(env);
  const notes: string[] = [];
  const moved: [string, string][] = [];
  for (const role of SERVICE_ROLES) {
    const oldName = legacyServiceName(role);
    const newName = serviceName(role);
    const oldUnit = path.join(dir, `${oldName}.service`);
    const newUnit = path.join(dir, `${newName}.service`);
    if (!fs.existsSync(oldUnit)) continue;
    if (fs.existsSync(newUnit)) { notes.push(`${oldName} and ${newName} are both installed; remove ${oldUnit} by hand`); continue; }
    fs.writeFileSync(newUnit, renameUnitText(fs.readFileSync(oldUnit, "utf8")));
    const oldDropIns = path.join(dir, `${oldName}.service.d`);
    if (fs.existsSync(oldDropIns)) {
      const newDropIns = path.join(dir, `${newName}.service.d`);
      fs.mkdirSync(newDropIns, { recursive: true });
      for (const file of fs.readdirSync(oldDropIns)) {
        const from = path.join(oldDropIns, file);
        if (fs.statSync(from).isFile()) fs.writeFileSync(path.join(newDropIns, file), renameUnitText(fs.readFileSync(from, "utf8")));
      }
    }
    const disabled = run("systemctl", ["--user", "disable", "--now", oldName]);
    if (disabled.code !== 0) notes.push(`systemctl disable ${oldName} failed: ${disabled.stderr.trim()}`);
    fs.rmSync(oldUnit, { force: true });
    fs.rmSync(oldDropIns, { recursive: true, force: true });
    moved.push([oldName, newName]);
  }
  // Every old unit is stopped here, so nothing writes to the old dirs while beforeStart moves them.
  notes.push(...beforeStart());
  if (!moved.length) return notes;
  run("systemctl", ["--user", "daemon-reload"]);
  for (const [oldName, name] of moved) {
    const r = run("systemctl", ["--user", "enable", "--now", name]);
    notes.push(r.code === 0 ? `replaced ${oldName} with ${name}` : `systemctl enable ${name} failed: ${r.stderr.trim()}`);
  }
  return notes;
}

/** Whether any old unit is still installed (setup checks for runner turns before stopping it). */
export function legacyUnitsInstalled(env: NodeJS.ProcessEnv): boolean {
  return SERVICE_ROLES.some((role) => fs.existsSync(path.join(unitsDir(env), `${legacyServiceName(role)}.service`)));
}
