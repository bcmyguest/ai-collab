// Run-in-terminal cards on a 390x844 phone: decided cards fold into the summary line, an open one leaves the chat in view, and Run shows "running" at once.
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
const browserTest = { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1" || (!built && "no production build of web/: run npm run build first"), timeout: 60_000 };
const ENV = { AI_COLLAB_RUN_IN_TERMINAL: "1" };
const HEIGHT = 844;

async function open(t) {
  const fixture = await phoneFixture({ env: ENV });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: HEIGHT }, isMobile: true, hasTouch: true });
  const [peer, session] = fixture.address.split("#");
  const request = (script) => createRunRequest({ peer, session, project: fixture.project, stateDir: fixture.stateDir },
    { script, cwd: mkdtempSync(join(tmpdir(), "ai-collab-run-cwd-")), reason: "Start the smoke run" }, { ...process.env, ...ENV });
  return { fixture, page, request };
}

const lines = (count, text) => Array.from({ length: count }, (_, i) => `${text} ${i + 1} ${"x".repeat(60)}`).join("\n") + "\n";

test("a decided run sits behind the summary line as one row; expanded, it stays bounded and the subagent pane keeps the chat in view", browserTest, async (t) => {
  const { fixture, page, request } = await open(t);
  const { id } = request(lines(40, "docker run"));
  const dir = join(runRoot(fixture.stateDir, fixture.project), id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "decision.json"), JSON.stringify({ decision: "run", by: "operator", at: Date.now() }) + "\n");
  writeFileSync(join(dir, "result.json"), JSON.stringify({ status: "done", exitCode: 125, signal: null, timedOut: false, startedAt: Date.now() - 101_000,
    finishedAt: Date.now(), durationMs: 101_000, stdoutTail: lines(60, "sha256:"), stderrTail: lines(30, "docker: error") }) + "\n");
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(fixture.address)}&subagent=run-live`);
  const cards = page.locator("[data-run-requests]");
  const summary = cards.locator("[data-run-summary] > button");
  await summary.getByText("1 failed", { exact: true }).waitFor({ timeout: 15_000 });
  await summary.click();
  const row = cards.locator(`[data-run-decided="${id}"] > button`);
  await row.getByText("Exit 125 · 101 s · operator").waitFor();
  await row.getByText("failed", { exact: true }).waitFor();
  const line = await row.boundingBox();
  assert.ok(line && line.height <= 48, `the decided row is ${line?.height}px tall`);
  assert.equal(await cards.getByText("Script · 41 lines").isVisible(), false, "the card stays folded until tapped");
  if (process.env.AI_COLLAB_SHOT_DIR) await page.screenshot({ path: join(process.env.AI_COLLAB_SHOT_DIR, "run-card-folded-390x844.png") });
  await row.click();
  await cards.getByText("Script · 41 lines").waitFor();
  const box = await cards.boundingBox();
  assert.ok(box && box.height <= HEIGHT * 0.35 + 1, `run cards take ${box?.height}px of ${HEIGHT}`);
  assert.ok(await cards.evaluate(node => node.scrollHeight <= node.clientHeight + 1), "the expanded card fits the strip whole, with no scrolling inside it");
  await cards.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const chat = await page.locator("[role=log]").first().boundingBox();
  assert.ok(chat && chat.y >= box.y + box.height && chat.height >= 150, `the chat below the cards is ${chat?.height}px tall`);
  if (process.env.AI_COLLAB_SHOT_DIR) await page.screenshot({ path: join(process.env.AI_COLLAB_SHOT_DIR, "run-card-done-390x844.png") });
});

test("Run shows running at once and reverts when the server refuses", browserTest, async (t) => {
  const { fixture, page, request } = await open(t);
  request("sleep 3\necho done\n");
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=project`);
  const cards = page.locator("[data-run-requests]");
  const run = cards.getByRole("button", { name: "Run", exact: true });
  await cards.getByText("matches the bytes shown").waitFor({ timeout: 15_000 });
  const held = Promise.withResolvers();
  const reached = Promise.withResolvers();
  await page.route("**/api/a2ui", async route => { reached.resolve(); await held.promise;
    await route.fulfill({ status: 409, json: { error: "Run refused: in fixture" } }); }, { times: 1 });
  await run.click();
  await reached.promise;
  await cards.locator("[data-run-summary] > button").getByText("Running 1", { exact: true }).waitFor({ timeout: 1000 });
  held.resolve();
  await cards.getByText("waiting", { exact: true }).waitFor({ timeout: 5000 });
  await page.getByRole("status").filter({ hasText: "in fixture" }).waitFor({ timeout: 5000 });
  await run.click();
  const summary = cards.locator("[data-run-summary] > button");
  await summary.getByText("Running 1", { exact: true }).waitFor({ timeout: 1000 });
  await summary.click();
  await cards.locator("[data-run-decided] > button").getByText("Running · operator").waitFor({ timeout: 5000 });
  if (process.env.AI_COLLAB_SHOT_DIR) await page.screenshot({ path: join(process.env.AI_COLLAB_SHOT_DIR, "run-card-running-390x844.png") });
});
