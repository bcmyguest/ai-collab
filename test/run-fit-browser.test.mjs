// Every run card renders whole inside the run strip, with nothing to scroll, at 390x844 and 390x667 (iPhone SE).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
const lines = (count, text) => Array.from({ length: count }, (_, i) => `${text} ${i + 1}`).join("\n");
// lib/run-terminal.ts caps a reason at 300 characters, so the longest one an agent can send.
const REASON = ("Apply the schema migration to the scratch database, rebuild the search index from the fixtures, "
  + "then print a row count per table so the follow-up review can compare them with the numbers from yesterday's run. ").repeat(2).slice(0, 300);

/** Asserts the strip shows every visible card and row whole and has nothing to scroll, and the chat stays in view below it. */
async function fits(page, height, what) {
  const geometry = await page.locator("[data-run-requests]").evaluate(strip => {
    const box = node => { const { top, bottom, left, right } = node.getBoundingClientRect(); return { top, bottom, left, right }; };
    const parts = [...strip.querySelectorAll("[data-run-card], [data-run-summary] > button, [data-run-decided] > button, [data-run-waiting] > button")]
      .filter(node => node.getClientRects().length > 0)
      .map(node => ({ name: node.dataset.runCard ? "card " + node.dataset.runCard : "row " + node.textContent.slice(0, 40), ...box(node) }));
    return { strip: box(strip), scrollHeight: strip.scrollHeight, clientHeight: strip.clientHeight, parts };
  });
  const { strip, parts } = geometry;
  assert.ok(geometry.scrollHeight <= geometry.clientHeight, `${what}: the strip scrolls (${geometry.scrollHeight} > ${geometry.clientHeight})`);
  assert.ok(parts.length > 0, `${what}: no cards`);
  for (const part of parts) {
    assert.ok(part.top >= strip.top - 0.5 && part.bottom <= strip.bottom + 0.5 && part.left >= strip.left - 0.5 && part.right <= strip.right + 0.5,
      `${what}: ${part.name} (${part.top}..${part.bottom}) leaves the strip (${strip.top}..${strip.bottom})`);
  }
  assert.ok(strip.bottom - strip.top <= height * 0.4, `${what}: the strip is ${strip.bottom - strip.top}px of ${height}`);
  const chat = await page.locator("[role=log]").first().boundingBox();
  assert.ok(chat && chat.y >= strip.bottom - 1 && chat.height >= height * 0.15, `${what}: the chat below the strip is ${chat?.height}px tall`);
}

/** A phone page on a fixture with finished runs (one with 2000 lines of stdout) and the given number of waiting runs, the newest with a 200-line script. */
async function scene(t, height, waitingRuns) {
  const fixture = await phoneFixture({ env: ENV });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height }, isMobile: true, hasTouch: true });
  const [peer, session] = fixture.address.split("#");
  const request = async (script, reason, cwd = mkdtempSync(join(tmpdir(), "ai-collab-run-cwd-"))) => {
    await delay(5);
    return createRunRequest({ peer, session, project: fixture.project, stateDir: fixture.stateDir }, { script, cwd, reason }, { ...process.env, ...ENV });
  };
  const finish = (id, exitCode, stdoutTail, stderrTail = "") => {
    const dir = join(runRoot(fixture.stateDir, fixture.project), id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "decision.json"), JSON.stringify({ decision: "run", by: "operator", at: Date.now() }) + "\n");
    writeFileSync(join(dir, "result.json"), JSON.stringify({ status: "done", exitCode, signal: null, timedOut: false, startedAt: Date.now() - 4000,
      finishedAt: Date.now(), durationMs: 4000, stdoutTail, stderrTail }) + "\n");
  };
  const deep = join(mkdtempSync(join(tmpdir(), "ai-collab-run-cwd-")), "a-rather-long-worktree-name", "packages", "web-console", "src");
  mkdirSync(deep, { recursive: true });
  finish((await request("node -v", "Check node")).id, 0, "v26.0.0\n");
  const long = await request("npm run build", "Build the console bundle and print every module the bundler emitted", deep);
  finish(long.id, 1, lines(2000, "emitted module"));
  if (waitingRuns > 2) await request("git status", "Show the tree state");
  if (waitingRuns > 1) await request("ls -la", "List the scratch folder");
  const pending = await request(lines(200, "echo step"), REASON, deep);
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(fixture.address)}`);
  const cards = page.locator("[data-run-requests]");
  await cards.getByText("matches the bytes shown").waitFor({ timeout: 15_000 });
  const shot = name => process.env.AI_COLLAB_SHOT_DIR && page.screenshot({ path: join(process.env.AI_COLLAB_SHOT_DIR, `run-fit-${height}-${name}.png`), animations: "disabled" });
  return { page, cards, long, pending, shot, summary: cards.locator("[data-run-summary] > button"), sheet: page.getByRole("dialog") };
}

for (const height of [844, 667]) {
  test(`at 390x${height} three waiting runs, a 200-line script and a 300-character reason render whole`, browserTest, async (t) => {
    const { page, cards, pending, shot, summary, sheet } = await scene(t, height, 3);
    await summary.getByText("2 more waiting · 1 done · 1 failed", { exact: true }).waitFor();
    assert.equal(await cards.locator("[data-run-card]").count(), 1, "one waiting card; the other two wait behind the summary line");
    assert.ok(await cards.getByRole("button", { name: "Run", exact: true }).isVisible());
    assert.ok(await cards.getByRole("button", { name: "Reject", exact: true }).isVisible());
    assert.ok(await cards.getByText("Script · 200 lines").isVisible(), "the script row shows the line count");
    await shot("pending");
    await fits(page, height, "waiting card");

    await cards.getByRole("button", { name: "Show all of Script" }).click();
    await sheet.getByText("echo step 200", { exact: true }).scrollIntoViewIfNeeded();
    assert.ok(await sheet.getByText("echo step 200", { exact: true }).isVisible(), "the sheet shows the whole script");
    assert.ok(await sheet.getByText(pending.sha256, { exact: false }).isVisible(), "the sheet shows the full sha256");
    assert.ok(await sheet.getByRole("button", { name: "Run", exact: true }).isVisible(), "the sheet offers Run after the script");
    await shot("script-sheet");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });

    await cards.getByRole("button", { name: REASON.slice(0, 40) }).click();
    await sheet.getByText(REASON.trim(), { exact: true }).waitFor();
    await shot("reason-sheet");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });

    await summary.click();
    await cards.locator("[data-run-waiting]").first().waitFor();
    await shot("list");
    await fits(page, height, "open list");

    const other = cards.locator("[data-run-waiting]").filter({ hasText: "List the scratch folder" });
    await other.locator("> button").click();
    await other.getByRole("button", { name: "Run", exact: true }).waitFor();
    await shot("waiting-row");
    await fits(page, height, "waiting run opened from the list");
    const earlier = cards.getByRole("button", { name: /earlier run/ });
    if (await earlier.isVisible()) {
      await other.locator("> button").click();
      await earlier.click();
      await sheet.locator("[data-run-decided] > button").filter({ hasText: "Build the console bundle" }).waitFor();
      await shot("earlier-sheet");
    }
  });

  test(`at 390x${height} a run's 2000-line output opens from its row and renders whole`, browserTest, async (t) => {
    const { page, cards, long, shot, summary, sheet } = await scene(t, height, 1);
    await summary.getByText("1 done · 1 failed", { exact: true }).waitFor();
    await fits(page, height, "waiting card");
    await summary.click();
    await cards.locator(`[data-run-decided="${long.id}"] > button`).click();
    await cards.getByText("stdout · 2000 lines").waitFor();
    assert.ok(await cards.getByText("emitted module 2000", { exact: true }).isVisible(), "the card previews the output's last line");
    await shot("expanded");
    await fits(page, height, "expanded output");
    await cards.getByRole("button", { name: "Show all of stdout" }).click();
    await sheet.getByText("emitted module 2000", { exact: true }).waitFor();
    assert.ok(await sheet.getByText("emitted module 2000", { exact: true }).isVisible(), "the output sheet opens at its last line");
    await shot("output-sheet");
  });
}
