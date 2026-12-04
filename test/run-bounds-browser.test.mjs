// Run cards on a 390x844 phone stay within 40% of the screen for any script or output length; "Show all" opens the full text in a sheet.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createRunRequest, runRoot } from "../lib/run-terminal.ts";
import { productionDistDir } from "../lib/ui-build-output.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));
// Without a production build phoneFixture fails in prepare() and leaves its fake bus open, so the run would hang.
const built = existsSync(join(WEB, productionDistDir(WEB), "BUILD_ID"));
const browserTest = { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1" || (!built && "no production build of web/: run npm run build first"), timeout: 90_000 };
const ENV = { AI_COLLAB_RUN_IN_TERMINAL: "1" };
const HEIGHT = 844;
const BOUND = HEIGHT * 0.4;
const shot = (page, name) => process.env.AI_COLLAB_SHOT_DIR && page.screenshot({ path: join(process.env.AI_COLLAB_SHOT_DIR, `run-bounds-${name}.png`), animations: "disabled" });
const lines = (count, text) => Array.from({ length: count }, (_, i) => `${text} ${i + 1}`).join("\n") + "\n";

async function bounded(page, what) {
  const strip = await page.locator("[data-run-requests]").boundingBox();
  assert.ok(strip && strip.height <= BOUND, `${what}: the run strip is ${strip?.height}px of ${HEIGHT}`);
  const chat = await page.locator("[role=log]").first().boundingBox();
  assert.ok(chat && chat.y >= strip.y + strip.height - 1 && chat.height >= 250, `${what}: the chat below the strip is ${chat?.height}px tall`);
  return strip;
}

test("a 200-line pending script and a 2000-line output keep the run strip under 40% and the chat in view", browserTest, async (t) => {
  const fixture = await phoneFixture({ env: ENV });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: HEIGHT }, isMobile: true, hasTouch: true });
  const [peer, session] = fixture.address.split("#");
  const request = (script, reason, cwd = mkdtempSync(join(tmpdir(), "ai-collab-run-cwd-"))) =>
    createRunRequest({ peer, session, project: fixture.project, stateDir: fixture.stateDir }, { script, cwd, reason }, { ...process.env, ...ENV });
  const finish = (id, exitCode, stdoutTail, stderrTail = "") => {
    const dir = join(runRoot(fixture.stateDir, fixture.project), id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "decision.json"), JSON.stringify({ decision: "run", by: "operator", at: Date.now() }) + "\n");
    writeFileSync(join(dir, "result.json"), JSON.stringify({ status: "done", exitCode, signal: null, timedOut: false, startedAt: Date.now() - 4000,
      finishedAt: Date.now(), durationMs: 4000, stdoutTail, stderrTail }) + "\n");
  };
  const deep = join(mkdtempSync(join(tmpdir(), "ai-collab-run-cwd-")), "a-rather-long-worktree-name", "packages", "web-console", "src");
  mkdirSync(deep, { recursive: true });
  const long = request("npm run build\n", "Build the console bundle and print every module the bundler emitted", deep);
  finish(long.id, 1, lines(2000, "emitted module").trimEnd(), lines(40, "warning: chunk over budget"));
  finish(request("node -v\n", "Check node").id, 0, "v26.0.0\n");
  const pending = request(lines(200, "echo step").trimEnd(), "Run the 200-step migration script against the scratch database, then print a row count per table");
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(fixture.address)}`);
  const cards = page.locator("[data-run-requests]");
  await cards.getByText("matches the bytes shown").waitFor({ timeout: 15_000 });

  await shot(page, "pending");
  await bounded(page, "pending");
  const strip = await cards.boundingBox();
  for (const name of ["Run", "Reject"]) {
    const button = await cards.getByRole("button", { name, exact: true }).boundingBox();
    assert.ok(button && button.y >= strip.y && button.y + button.height <= strip.y + strip.height + 1, `${name} sits inside the strip without scrolling it`);
  }
  assert.ok(await cards.getByText("200 lines").isVisible(), "the script shows its line count");
  await cards.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await shot(page, "pending-scrolled");
  const scrolled = await cards.getByRole("button", { name: "Run", exact: true }).boundingBox();
  assert.ok(scrolled && scrolled.y + scrolled.height <= strip.y + strip.height + 1, "Run stays in the strip at its end");
  await cards.evaluate(node => { node.scrollTop = 0; });

  await cards.getByRole("button", { name: "Show all of Script" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByText("echo step 200", { exact: true }).scrollIntoViewIfNeeded();
  assert.ok(await sheet.getByText("echo step 200", { exact: true }).isVisible(), "the sheet shows the script's last line");
  assert.ok(await sheet.getByText(pending.sha256, { exact: false }).isVisible(), "the sheet shows the sha256");
  const box = await sheet.boundingBox();
  assert.ok(box && box.height >= HEIGHT * 0.7, `the full-text sheet is ${box?.height}px tall`);
  await shot(page, "script-sheet");
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });

  const summary = cards.locator("[data-run-summary] > button");
  await summary.getByText("1 done · 1 failed", { exact: true }).click();
  await cards.locator(`[data-run-decided="${long.id}"] > button`).click();
  await cards.getByText("2000 lines").waitFor();
  await cards.getByRole("button", { name: "Show all of stdout" }).scrollIntoViewIfNeeded();
  await shot(page, "expanded");
  await bounded(page, "expanded");

  await cards.getByRole("button", { name: "Show all of stdout" }).click();
  await sheet.getByText("emitted module 2000", { exact: true }).scrollIntoViewIfNeeded();
  assert.ok(await sheet.getByText("emitted module 2000", { exact: true }).isVisible(), "the sheet shows the output's last line");
  await shot(page, "output-sheet");
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });

  await cards.locator(`[data-run-decided="${long.id}"] > button`).click();
  await summary.click();
  await cards.getByRole("button", { name: "Reject", exact: true }).click();
  await summary.getByText("1 done · 1 failed · 1 rejected", { exact: true }).waitFor({ timeout: 5000 });
  await cards.locator("[data-run-decided]").first().waitFor({ state: "hidden" });
  await cards.locator("[data-surface]").first().waitFor({ state: "hidden" });
  await shot(page, "summary");
  const folded = await bounded(page, "summary");
  assert.ok(folded.height <= 60, `the folded summary is ${folded.height}px tall`);
});
