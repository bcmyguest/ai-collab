// Run cards on a 390x844 phone: a waiting run keeps its full card; finished ones fold into one summary line that opens by keyboard to a row per run.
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
const shot = (page, name) => process.env.AI_COLLAB_SHOT_DIR && page.screenshot({ path: join(process.env.AI_COLLAB_SHOT_DIR, name), animations: "disabled" });

test("finished runs fold into one line; the waiting run keeps Run and Reject in view", browserTest, async (t) => {
  const fixture = await phoneFixture({ env: ENV });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const [peer, session] = fixture.address.split("#");
  const request = (script, reason) => createRunRequest({ peer, session, project: fixture.project, stateDir: fixture.stateDir },
    { script, cwd: mkdtempSync(join(tmpdir(), "ai-collab-run-cwd-")), reason }, { ...process.env, ...ENV });
  const finish = (id, exitCode, stdoutTail) => {
    const dir = join(runRoot(fixture.stateDir, fixture.project), id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "decision.json"), JSON.stringify({ decision: "run", by: "operator", at: Date.now() }) + "\n");
    writeFileSync(join(dir, "result.json"), JSON.stringify({ status: "done", exitCode, signal: null, timedOut: false, startedAt: Date.now() - 2000,
      finishedAt: Date.now(), durationMs: 2000, stdoutTail, stderrTail: "" }) + "\n");
  };
  finish(request("npm test\n", "Run the unit tests").id, 0, "ok\n");
  finish(request("docker build .\n", "Build the image").id, 125, "docker: error\n");
  finish(request("node -v\n", "Check node").id, 0, "v26.0.0\n");
  request("git status\n", "Show the tree state");
  await page.goto(`${fixture.url}/#project=${fixture.project}&level=session&harness=claude&session=${encodeURIComponent(fixture.address)}`);
  const cards = page.locator("[data-run-requests]");
  await cards.getByText("matches the bytes shown").waitFor({ timeout: 15_000 });
  assert.ok(await cards.getByRole("button", { name: "Run", exact: true }).isVisible(), "the waiting run shows Run without expanding");
  assert.ok(await cards.getByRole("button", { name: "Reject", exact: true }).isVisible(), "the waiting run shows Reject without expanding");
  const summary = cards.locator("[data-run-summary] > button");
  await summary.getByText("2 done · 1 failed", { exact: true }).waitFor();
  const line = await summary.boundingBox();
  assert.ok(line && line.height <= 48, `the summary line is ${line?.height}px tall`);
  const box = await cards.boundingBox();
  assert.ok(box && line.y - box.y < 4, "the summary line sits at the top of the run box, above the waiting card");
  assert.equal(await summary.getAttribute("aria-expanded"), "false");
  assert.equal(await cards.locator("[data-run-decided]").first().isVisible(), false, "finished runs stay folded");
  await shot(page, "run-summary-folded-390x844.png");
  await summary.focus();
  await page.keyboard.press("Enter");
  assert.equal(await summary.getAttribute("aria-expanded"), "true");
  const rows = cards.locator("[data-run-decided] > button");
  await rows.getByText("Exit 125 · 2.0 s · operator · Build the image").waitFor();
  assert.equal(await rows.count(), 3);
  await shot(page, "run-summary-rows-390x844.png");
  await rows.filter({ hasText: "Build the image" }).focus();
  await page.keyboard.press("Space");
  await cards.getByText("docker: error").waitFor();
  await shot(page, "run-summary-open-390x844.png");
});
