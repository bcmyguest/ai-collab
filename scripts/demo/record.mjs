#!/usr/bin/env node
/**
 * Records the README demo: the in-process bus (test/helpers/fake-ntfy.mjs), the built Next.js UI, real hook processes and sendMessage
 * drive scripts/demo/scenario.mjs in a 390×844 dark phone viewport; a CDP screenshot loop captures frames
 * and encode.mjs turns them into the GIF. Touches no real bus topic, config or session.
 * Usage: npm run demo [-- --out docs/demo.gif --keep]
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HOOK = join(ROOT, "scripts/ai-collab-hook.mjs");
const HARNESS = join(ROOT, "scripts/demo/harness.mjs");
const CALCULATOR = join(ROOT, "scripts/demo/calculator.html");
const PROJECT = "calc-demo";
// The sessions' reported working directory: a fixed path, so no temp or home path shows in a frame.
const CWD = "/work/calc-demo";
const FRAME_GAP_MS = 1000 / 20; // capture at most 20 frames per second
const EASE_WAIT_MS = 850;
const FAST = 3;
const SPOT_ZOOM = 1;
const SPOT_PAD = 6;
const PING_MS = 4500;
const RUN_MODELS = { claude: ["claude-haiku-5-5"], codex: ["gpt-5"], cursor: ["deepseek-v41-flash-1017-high"] };

const { values: args } = parseArgs({ options: { out: { type: "string", default: join(ROOT, "docs/demo.gif") }, keep: { type: "boolean", default: false } } });

const PLAYWRIGHT_CACHE = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), ".cache/ms-playwright");
// Isolate this process before any ai-collab module reads the environment: a throwaway HOME, the in-process bus, no real project.
// Keep the build directory choice before the AI_COLLAB_* scrub below; next() reads it when the UI starts.
const NEXT_DIST = process.env.AI_COLLAB_NEXT_DIST || ".next";
const work = mkdtempSync(join(tmpdir(), "calc-demo-"));
const home = join(work, "home");
mkdirSync(join(home, ".codex"), { recursive: true });
for (const key of Object.keys(process.env)) if (key.startsWith("AI_COLLAB_") || key.startsWith("CODEX_") || key.startsWith("CLAUDE")) delete process.env[key];
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
for (const [key, dir] of [["XDG_DATA_HOME", ".local/share"], ["XDG_CONFIG_HOME", ".config"], ["XDG_STATE_HOME", ".local/state"], ["XDG_CACHE_HOME", ".cache"]]) process.env[key] = join(home, dir);
process.env.AI_COLLAB_NEXT_DIST = NEXT_DIST;

const { chromium } = await import("playwright-core");
const { startFakeNtfy } = await import(join(ROOT, "test/helpers/fake-ntfy.mjs"));
const { loadConfig, sessionLabel } = await import(join(ROOT, "lib/config.ts"));
const { claimInbox, replyToOperator, sendMessage } = await import(join(ROOT, "lib/messaging.ts"));
const { createUi, installUi } = await import(join(ROOT, "web/server/ui.ts"));
const { advanceRun, runStatus, startRun } = await import(join(ROOT, "lib/pattern-runs.ts"));
const { taskStoreFile } = await import(join(ROOT, "lib/tasks.ts"));
const { scenario } = await import("./scenario.mjs");
const { encode, LAYOUT, VIEWPORT } = await import("./encode.mjs");

const STAGE_CSS = `*{box-sizing:border-box;margin:0}body{width:${LAYOUT.width}px;height:${LAYOUT.height}px;overflow:hidden;font-family:Inter,"Segoe UI","DejaVu Sans",system-ui,sans-serif;color:#f8fafc;
background:radial-gradient(120% 70% at 15% 0%,#312e81 0%,transparent 60%),radial-gradient(90% 60% at 100% 100%,#0e7490 0%,transparent 55%),#0b1020}`;

function chromePath() {
  if (process.env.DEMO_CHROME) return process.env.DEMO_CHROME;
  try { const bundled = chromium.executablePath(); if (existsSync(bundled)) return bundled; } catch {}
  const cache = PLAYWRIGHT_CACHE;
  const found = existsSync(cache) ? readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split("-")[1] - a.split("-")[1]) : [];
  for (const dir of found) for (const exe of ["chrome-linux64/chrome", "chrome-linux/chrome", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"]) if (existsSync(join(cache, dir, exe))) return join(cache, dir, exe);
  throw new Error("No Chromium found: set DEMO_CHROME or run `npx playwright-core install chromium`");
}

// Slides a phone-style notification in from the top; a tap opens the item's thread like the service worker does.
function banner({ payload, ms }) {
  document.getElementById("demo-ping")?.remove();
  const el = document.createElement("button");
  el.id = "demo-ping";
  el.setAttribute("aria-label", "Notification: " + payload.title);
  el.style.cssText = "position:fixed;left:8px;right:8px;top:8px;z-index:2147483647;display:flex;gap:10px;align-items:flex-start;text-align:left;padding:11px 12px;border-radius:18px;border:1px solid #ffffff26;background:#27272aee;color:#fafafa;font:13px/1.35 system-ui,sans-serif;box-shadow:0 10px 30px #0009;transform:translateY(-130%);transition:transform .35s cubic-bezier(.2,.9,.3,1.2)";
  const icon = document.createElement("img");
  icon.src = "/icon.svg"; icon.alt = ""; icon.style.cssText = "width:34px;height:34px;border-radius:9px;flex:none;background:#4f46e5";
  const text = document.createElement("div");
  text.style.cssText = "min-width:0;flex:1";
  const head = document.createElement("div");
  head.style.cssText = "display:flex;justify-content:space-between;color:#a1a1aa;font-size:11px";
  head.append(Object.assign(document.createElement("span"), { textContent: "AI Collab · " + payload.project }), Object.assign(document.createElement("span"), { textContent: "now" }));
  const title = Object.assign(document.createElement("div"), { textContent: payload.title });
  title.style.cssText = "font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  const body = Object.assign(document.createElement("div"), { textContent: payload.body });
  body.style.cssText = "display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#e4e4e7";
  text.append(head, title, body);
  el.append(icon, text);
  el.onclick = () => { location.hash = payload.url.slice(payload.url.indexOf("#")); el.remove(); };
  document.body.append(el);
  requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transform = "translateY(0)"; }));
  setTimeout(() => { el.style.transform = "translateY(-130%)"; setTimeout(() => el.remove(), 400); }, ms);
}

// A long-lived fake harness process for one session; run() spawns the real hook under it, say() posts chat.
function agent(env, host, sessionId) {
  const proc = spawn(process.execPath, [HARNESS, HOOK], { argv0: host, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map(), received = [];
  let n = 0;
  createInterface({ input: proc.stdout }).on("line", (line) => { const r = JSON.parse(line); waiting.get(r.n)?.(r); waiting.delete(r.n); });
  const label = sessionLabel(sessionId);
  const cfg = loadConfig({ ...env, AI_COLLAB_PEER: host, AI_COLLAB_SESSION: label });
  const request = (input, activityOnly) => ({ args: [...(activityOnly ? ["--activity"] : []), "--host", host], env: { ...env, AI_COLLAB_PEER: host }, input: { cwd: CWD, session_id: sessionId, ...input } });
  return {
    id: host + "#" + label,
    run: (input, activityOnly = false) => new Promise((resolve) => {
      n += 1; waiting.set(n, resolve);
      proc.stdin.write(JSON.stringify({ n, ...request(input, activityOnly) }) + "\n");
    }),
    say: (body, opts) => sendMessage(cfg, "all", body, opts),
    // Reads the operator's direct message containing match off the inbox, as the session's next hook would.
    receive: async (match) => {
      const message = (await claimInbox(cfg)).find((m) => m.body.includes(match));
      if (message) received.push(message);
      return message;
    },
    // Answers that message (read now if receive() has not), as an agent's reply_to_operator call would.
    reply: async (match, body, opts) => {
      const message = received.find((m) => m.body.includes(match)) ?? (await claimInbox(cfg)).find((m) => m.body.includes(match));
      if (!message) throw new Error("no operator message matching " + match);
      return replyToOperator(cfg, message.id, body, opts);
    },
    close: () => proc.kill(),
  };
}

// Pattern runs on the demo store: role starts are stubbed to addresses, and each clock read moves 60 s past the start gate.
function patternRuns(cfg, env) {
  let n = 0, t = Date.now() - 3_600_000;
  const now = () => (t += 60_000);
  const start = async (_cfg, options) => ({ status: "started", session: `${options.harness}#${(++n).toString(16).padStart(16, "0")}`, detail: "demo" });
  return {
    start: (name, task) => startRun(cfg, name, task, env, { start, models: RUN_MODELS, now }),
    advance: (run, event, note) => { const live = runStatus(cfg, run.id); return advanceRun(cfg, run.id, event, { note, caller: live.sessions[live.active], env, start, now }); },
  };
}

async function startNext(instance) {
  installUi(instance);
  const next = createRequire(join(ROOT, "package.json"))("next");
  const app = next({ dir: join(ROOT, "web"), dev: false, hostname: "127.0.0.1", port: 0 });
  await app.prepare();
  const handle = app.getRequestHandler();
  const server = http.createServer((req, res) => handle(req, res)).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: "http://127.0.0.1:" + server.address().port, close: () => { server.closeAllConnections(); server.close(); instance.close(); } };
}

// The finished calculator, driven to 12 × 7 = 84 and screenshotted, as the agent's attachment.
async function calculatorShot(browser, file) {
  const page = await browser.newPage({ viewport: { width: 340, height: 520 }, deviceScaleFactor: 2, colorScheme: "dark" });
  await page.goto("file://" + CALCULATOR);
  for (const key of ["1", "2", "×", "7", "="]) await page.getByRole("button", { name: key, exact: true }).click();
  await page.getByLabel("Display").filter({ hasText: "84" }).waitFor();
  await page.screenshot({ path: file });
  await page.close();
}

// Camera, caption and speed marks against wall-clock time, plus a CDP screenshot loop (device pixels) to PNG files.
async function recorder(page, dir) {
  const frames = [], cameras = [], captions = [], speeds = [];
  const cdp = await page.context().newCDPSession(page);
  let running = true, count = 0;
  const loop = (async () => {
    while (running) {
      const t = Date.now();
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true, clip: { x: 0, y: 0, ...VIEWPORT, scale: 2 } }).catch(() => ({}));
      if (!data) continue;
      const file = `f${String(count++).padStart(5, "0")}.png`;
      writeFileSync(join(dir, file), Buffer.from(data, "base64"));
      frames.push({ t, file });
      const rest = FRAME_GAP_MS - (Date.now() - t);
      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
    }
  })();
  const wait = (ms) => page.waitForTimeout(ms);
  return {
    frames, cameras, captions, speeds, t0: Date.now(),
    caption(title, sub) { if (captions.at(-1)?.title !== title) captions.push({ t: Date.now(), title, sub, step: captions.length + 1 }); },
    // Plays a waiting stretch (hook processes, typing) at FAST× in the output.
    async fast(fn) { speeds.push({ t: Date.now(), speed: FAST }); try { return await fn(); } finally { speeds.push({ t: Date.now(), speed: 1 }); } },
    wait,
    // Eases toward the union of the locators' boxes at the given zoom, clamped to the viewport.
    // left: keep the boxes' left edge in view and let a wide row run off the right edge.
    async focus(locators, { zoom = 1.7, anchor = "center", left = false } = {}) {
      const boxes = (await Promise.all(locators.map((l) => l.boundingBox().catch(() => null)))).filter(Boolean);
      if (!boxes.length) return;
      const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
      const x1 = Math.max(...boxes.map((b) => b.x + b.width)), y1 = Math.max(...boxes.map((b) => b.y + b.height));
      const z = Math.max(1, Math.min(zoom, left ? Infinity : VIEWPORT.width / (x1 - x0 + 24), VIEWPORT.height / (y1 - y0 + 24)));
      const w = VIEWPORT.width / z, h = VIEWPORT.height / z;
      const x = left ? x0 - 12 : (x0 + x1) / 2 - w / 2;
      const y = anchor === "top" ? y0 - 16 : anchor === "bottom" ? y1 + 16 - h : (y0 + y1) / 2 - h / 2;
      const clamp = (v, max) => Math.min(Math.max(v, 0), max);
      cameras.push({ t: Date.now(), rect: { x: clamp(x, VIEWPORT.width - w), y: clamp(y, VIEWPORT.height - h), w, h } });
      await wait(EASE_WAIT_MS);
    },
    // Rings the locators' elements without dimming the page (a full-screen dim rewrites every GIF pixel twice); the ring follows them as the page scrolls.
    async spotlight(locators, { zoom = SPOT_ZOOM, ...rest } = {}) {
      await page.evaluate(() => document.querySelectorAll("[data-demo-spot]").forEach((el) => el.removeAttribute("data-demo-spot")));
      for (const l of locators) await l.evaluate((el) => el.setAttribute("data-demo-spot", "")).catch(() => {});
      await page.evaluate((pad) => {
        if (window.__demoSpot) return;
        const ring = Object.assign(document.createElement("div"), { id: "demo-spot" });
        ring.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border-radius:14px;box-shadow:0 0 0 2px #a5b4fc,0 0 24px 4px #6366f199;opacity:0;transition:opacity .3s";
        document.body.append(ring);
        window.__demoSpot = true;
        const tick = () => {
          const rects = [...document.querySelectorAll("[data-demo-spot]")].map((el) => el.getBoundingClientRect()).filter((r) => r.width);
          if (rects.length) {
            const x0 = Math.min(...rects.map((r) => r.left)) - pad, y0 = Math.min(...rects.map((r) => r.top)) - pad;
            const x1 = Math.max(...rects.map((r) => r.right)) + pad, y1 = Math.max(...rects.map((r) => r.bottom)) + pad;
            Object.assign(ring.style, { left: x0 + "px", top: y0 + "px", width: x1 - x0 + "px", height: y1 - y0 + "px", opacity: "1" });
          } else ring.style.opacity = "0";
          requestAnimationFrame(tick);
        };
        tick();
      }, SPOT_PAD);
      await this.focus(locators, { zoom, ...rest });
    },
    async wide() {
      await page.evaluate(() => document.querySelectorAll("[data-demo-spot]").forEach((el) => el.removeAttribute("data-demo-spot"))).catch(() => {});
      cameras.push({ t: Date.now(), rect: null });
      await wait(EASE_WAIT_MS);
    },
    async stop() { await wait(200); running = false; await loop; },
  };
}

// Caption stages, title and end cards rendered as PNGs at the output size.
async function renderCards(browser, dir, captions) {
  const page = await browser.newPage({ viewport: { width: LAYOUT.width, height: LAYOUT.height }, deviceScaleFactor: 1 });
  const s = LAYOUT.screen, b = LAYOUT.bezel;
  const phone = `<div style="position:absolute;left:${s.left - b}px;top:${s.top - b}px;width:${s.width + 2 * b}px;height:${s.height + 2 * b}px;border-radius:${s.radius + b}px;background:#05070d;border:1px solid #ffffff2a;box-shadow:0 30px 80px #000a,0 0 0 1px #00000080,0 0 60px #6366f133"></div>`;
  const shot = async (html, name) => { await page.setContent(`<style>${STAGE_CSS}</style>${html}`); await page.evaluate(() => document.fonts.ready); await page.screenshot({ path: join(dir, name) }); return name; };
  for (const c of captions) {
    c.stage = await shot(`<div style="position:absolute;left:0;right:0;top:30px;text-align:center">
      <div style="display:inline-block;padding:3px 10px;border-radius:99px;background:#6366f133;color:#c7d2fe;font:600 12px/18px inherit;letter-spacing:.08em">${c.step} / ${captions.length}</div>
      <div style="margin-top:8px;font-weight:700;font-size:25px;letter-spacing:-.01em">${c.title}</div>
      <div style="margin-top:4px;font-size:15px;color:#a5b4fc">${c.sub}</div></div>${phone}`, `stage-${c.step}.png`);
  }
  const card = (head, sub, foot) => `<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px;padding:40px">
    <div style="width:76px;height:76px;border-radius:22px;background:linear-gradient(135deg,#6366f1,#06b6d4);display:grid;place-items:center;font-size:38px;box-shadow:0 12px 40px #6366f166">💬</div>
    <div style="font-weight:800;font-size:46px;letter-spacing:-.02em">${head}</div>
    <div style="font-size:22px;color:#c7d2fe;line-height:1.35">${sub}</div>
    <div style="margin-top:18px;font-size:15px;color:#94a3b8">${foot}</div></div>`;
  const title = await shot(card("AI Collab", "your agents,<br>from your phone", "Claude Code · Codex · Cursor · OpenCode · pi"), "title.png");
  const end = await shot(card("AI Collab", "chat · activity · patterns<br>tasks · decisions", "self-hosted over a local message bus"), "end.png");
  await page.close();
  return { title, end };
}

if (!existsSync(join(ROOT, "web", NEXT_DIST, "BUILD_ID"))) { console.error("Build the UI first: npm run demo builds it"); process.exit(1); }
const frameDir = join(work, "frames");
mkdirSync(frameDir, { recursive: true });
mkdirSync(join(work, PROJECT), { recursive: true });
// The UI posts with an operator token, so the bus marks the Allow tap operator-verified and the hook accepts it.
const operatorToken = "op_demo_" + randomBytes(12).toString("hex");
const fake = await startFakeNtfy({ operatorToken });
const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: join(home, ".codex"), XDG_DATA_HOME: process.env.XDG_DATA_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, AI_COLLAB_URL: fake.url, AI_COLLAB_PROJECT: PROJECT, AI_COLLAB_PEERS: "claude,codex,cursor", AI_COLLAB_STATE_DIR: join(work, "state"), AI_COLLAB_POLL_INTERVAL_MS: "0" };
Object.assign(process.env, env);
const operator = { ...loadConfig({ ...env, AI_COLLAB_PEER: "operator" }), operatorToken };
const refuse = async () => { throw new Error("disabled in the demo"); };
// The UI's real push payloads (web/server/push.ts notice) drawn as a phone notification banner instead of sent.
const pings = { show: async () => {}, shown: [] };
const notifier = { notify: async (key, payload) => { pings.shown.push(payload); await pings.show(payload); }, publicKey: () => "", subscribe() {}, unsubscribe: () => false, subscriptions: () => [], send: refuse };
const server = await startNext(createUi({ projects: [operator], env, control: refuse, start: refuse, setMode: refuse, push: notifier }));
const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
const agents = { claude: agent(env, "claude", "calc-demo-claude"), codex: agent(env, "codex", "calc-demo-codex") };
let exit = 0;
try {
  const screenshot = join(work, "calculator.png");
  await calculatorShot(browser, screenshot);
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" });
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(server.url + "/#project=" + PROJECT);
  await page.getByLabel("Message", { exact: true }).waitFor();
  await page.waitForLoadState("networkidle").catch(() => {});
  // Spinners repaint every frame and the GIF stores each changed pixel; a still spinner keeps the file small.
  await page.addStyleTag({ content: ".animate-spin{animation:none!important}" });
  pings.show = (payload) => page.evaluate(banner, { payload, ms: PING_MS }).catch(() => {});
  const rec = await recorder(page, frameDir);
  rec.t0 = Date.now();
  const writeTasks = (doc) => { const file = taskStoreFile(PROJECT, env); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(doc)); };
  const runs = patternRuns(operator, env);
  const { skipped } = await scenario({ page, rec, agents, fake, screenshot, project: PROJECT, pings, runs, writeTasks });
  await rec.stop();
  const cards = await renderCards(browser, frameDir, rec.captions);
  writeFileSync(join(frameDir, "timeline.json"), JSON.stringify({ t0: rec.t0, t1: Date.now(), frames: rec.frames, cameras: rec.cameras, captions: rec.captions, speeds: rec.speeds, ...cards, skipped }));
  console.log(`recorded ${rec.frames.length} frames in ${((rec.frames.at(-1).t - rec.t0) / 1000).toFixed(1)} s${skipped.length ? "; skipped: " + skipped.join(", ") : ""}`);
  mkdirSync(dirname(args.out), { recursive: true });
  const result = await encode(frameDir, args.out);
  console.log(`${args.out}: ${(result.bytes / 1048576).toFixed(2)} MB, ${result.seconds} s, ${result.frames} GIF frames at ${result.fps} fps`);
} catch (err) {
  console.error(err);
  exit = 1;
} finally {
  for (const a of Object.values(agents)) a.close();
  await browser.close();
  server.close();
  await fake.close();
  if (args.keep || exit) console.log("recording kept in " + work);
  else rmSync(work, { recursive: true, force: true });
  process.exit(exit);
}
