// Captures the operator UI on origin/main and on this checkout for the routes a change touches, so a reviewer can
// compare before and after at phone and desktop widths. Skips with a message when no Chromium is installed.
//   node scripts/ui-screens.mjs                 routes from the web/app, web/lib and web/components files changed since origin/main
//   node scripts/ui-screens.mjs tasks home      named routes (the SCREENS names in tools/screen-state.mjs)
//   node scripts/ui-screens.mjs --base <ref>    compare against another ref (default origin/main)
//   node scripts/ui-screens.mjs --out <dir>     output root (default /tmp/ui-screens)
// Writes <out>/<YYYY-MM-DD>/<route>/{before,after}-<width>x<height>.png. See .harness/stages/review.md.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SCREENS } from "../tools/screen-state.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const ALL_ROUTES = SCREENS.map(([name]) => name);
export const VIEWPORTS = [{ width: 390, height: 844 }, { width: 1280, height: 800 }];
const BUILD_DIR = ".next-screens";
const ANIMATIONS_OFF = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";

// First match wins, on the file's basename. A web file that no rule names captures every route.
const RULES = [
  [/^home\.jsx?$/, ["home"]],
  [/^decisions\.jsx?$/, ["home", "inbox"]],
  [/^compaction/, ["compactions"]],
  [/^(task-board|task-graph|task-tags)\.js$/, ["tasks"]],
  [/^(pattern|patterns|team-editor)[\w.-]*\.(jsx?|tsx?)$/, ["patterns"]],
  [/^(chat|composer|reply-quote|quote|mentions|message-routing|operator-messages|slash-commands|send-confirmation)[\w.-]*\.(jsx?|tsx?)$/, ["chat", "session"]],
];

/** The routes one changed file can change on screen. Files outside web/app, web/lib and web/components change none. */
export function routesForFile(file) {
  const path = String(file).replaceAll("\\", "/");
  if (!/^web\/(app|lib|components)\//.test(path)) return [];
  const rule = RULES.find(([pattern]) => pattern.test(basename(path)));
  return rule ? [...rule[1]] : [...ALL_ROUTES];
}

/** The routes any of the changed files can change, in SCREENS order. */
export function routesForFiles(files) {
  const hit = new Set(files.flatMap(routesForFile));
  return ALL_ROUTES.filter(route => hit.has(route));
}

/** Named routes from the command line, in SCREENS order. Throws on a name SCREENS does not have. */
export function parseRoutes(names) {
  for (const name of names) {
    if (!ALL_ROUTES.includes(name)) throw new Error(`unknown route "${name}"; choose from ${ALL_ROUTES.join(", ")}`);
  }
  return ALL_ROUTES.filter(route => names.includes(route));
}

export function outputPath({ out, date, route, side, viewport }) {
  return join(out, date, route, `${side}-${viewport.width}x${viewport.height}.png`);
}

/** A Chromium to drive: CHROME_PATH when set (null if that file is missing), else the newest Playwright build in its cache. */
export function findChromium({ env = process.env, home = homedir(), exists = existsSync, list = readdirSync } = {}) {
  if (env.CHROME_PATH) return exists(env.CHROME_PATH) ? env.CHROME_PATH : null;
  const cache = env.PLAYWRIGHT_BROWSERS_PATH || join(home, ".cache", "ms-playwright");
  if (!exists(cache)) return null;
  const builds = list(cache)
    .filter(name => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.slice("chromium-".length)) - Number(a.slice("chromium-".length)));
  for (const build of builds) {
    for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const path = join(cache, build, sub);
      if (exists(path)) return path;
    }
  }
  return null;
}

function changedFiles(base) {
  const mergeBase = execFileSync("git", ["merge-base", base, "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  return execFileSync("git", ["diff", "--name-only", mergeBase], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
}

function parseArgs(argv) {
  const opts = { base: "origin/main", out: join(tmpdir(), "ui-screens"), capture: false, side: "after", date: new Date().toISOString().slice(0, 10), routes: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base") opts.base = argv[++i];
    else if (arg === "--out") opts.out = resolve(argv[++i]);
    else if (arg === "--side") opts.side = argv[++i];
    else if (arg === "--date") opts.date = argv[++i];
    else if (arg === "--capture") opts.capture = true;
    else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
    else opts.routes.push(arg);
  }
  return opts;
}

function run(command, args, cwd, env = {}) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.status} in ${cwd}`);
}

/** Production build of one checkout's web/ into BUILD_DIR. npm ci only when the checkout has no node_modules yet. */
function build(tree) {
  if (!existsSync(join(tree, "node_modules", "next"))) run("npm", ["ci", "--no-audit", "--no-fund"], tree);
  run(process.execPath, [join(tree, "node_modules", "next", "dist", "bin", "next"), "build", "web"], tree, { TEMMO_NEXT_DIST: BUILD_DIR });
}

/** Runs in the checkout being captured: serves its build with the fixture, then screenshots each route at each viewport. */
async function capture({ routes, side, out, date }) {
  const { chromium } = await import("playwright-core");
  const { phoneFixture } = await import("../tools/smoke-ui.mjs");
  const fixture = await phoneFixture({ homeSessions: true, kanban: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    const session = fixture.sessions?.[0]?.id || fixture.address;
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
      const page = await context.newPage();
      try {
        for (const route of routes) {
          const hash = SCREENS.find(([name]) => name === route)[1].replace("PROJECT", fixture.project).replace("SESSION", encodeURIComponent(session));
          await page.goto(`${fixture.url}/${hash}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
          await page.addStyleTag({ content: ANIMATIONS_OFF });
          await page.waitForTimeout(400);
          const path = outputPath({ out, date, route, side, viewport });
          mkdirSync(dirname(path), { recursive: true });
          await page.screenshot({ path, animations: "disabled" });
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await fixture.close();
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.capture) {
    await capture({ routes: parseRoutes(opts.routes), side: opts.side, out: opts.out, date: opts.date });
    return 0;
  }
  const routes = opts.routes.length ? parseRoutes(opts.routes) : routesForFiles(changedFiles(opts.base));
  if (!routes.length) {
    console.log(`ui-screens: no web/app, web/lib or web/components file changed since ${opts.base}; nothing to capture.`);
    return 0;
  }
  const chrome = findChromium();
  if (!chrome) {
    console.log("ui-screens: skipped, no Chromium found. Set CHROME_PATH or run `npx playwright install chromium`. This is not a pass.");
    return 0;
  }
  const scratch = mkdtempSync(join(tmpdir(), "ui-screens-"));
  const base = join(scratch, "base");
  execFileSync("git", ["worktree", "add", "--detach", base, opts.base], { cwd: ROOT, stdio: "inherit" });
  try {
    // origin/main predates this script, so the capture runs from a copy of it placed in that checkout.
    mkdirSync(join(base, "scripts"), { recursive: true });
    copyFileSync(SELF, join(base, "scripts", "ui-screens.mjs"));
    for (const [side, tree] of [["before", base], ["after", ROOT]]) {
      build(tree);
      run(process.execPath, [join(tree, "scripts", "ui-screens.mjs"), "--capture", "--side", side, "--out", opts.out, "--date", opts.date, ...routes],
        tree, { CHROME_PATH: chrome, TEMMO_NEXT_DIST: BUILD_DIR });
    }
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", base], { cwd: ROOT, stdio: "ignore" });
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log(`ui-screens: wrote ${routes.join(", ")} before and after at ${VIEWPORTS.map(v => v.width + "x" + v.height).join(" and ")} under ${join(opts.out, opts.date)}`);
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
