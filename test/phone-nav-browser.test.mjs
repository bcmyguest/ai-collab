// The phone's bottom bar (Threads, Decisions, Tasks, Menu) under the chat, and the desktop sidebar's Decisions button.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

// Set AI_COLLAB_SCREENSHOTS to a directory to keep the 360px chat and the desktop sidebar.
const SHOTS = process.env.AI_COLLAB_SCREENSHOTS || "";
const browserTest = { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1", timeout: 60_000 };

async function open(t, options, hash) {
  const fixture = await phoneFixture({ peers: "claude" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext(options)).newPage();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, ...hash }));
  return { fixture, page };
}

test("at 360px the bar sits under the composer with 44px tabs, and Decisions and Tasks open their views", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }, { level: "project" });
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.waitFor();
  const bar = page.getByRole("navigation", { name: "Sections" });
  await bar.waitFor();
  const tabs = ["Threads", /^Decisions/, "Tasks", "Menu"];
  for (const name of tabs) {
    const box = await bar.getByRole("button", { name, exact: typeof name === "string" }).boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, String(name) + " is a 44px target: " + JSON.stringify(box));
  }
  const barBox = await bar.boundingBox();
  const [composerBox, mainBox] = [await composer.boundingBox(), await page.locator("main").boundingBox()];
  assert.ok(composerBox && barBox && composerBox.y + composerBox.height <= barBox.y + 0.5, "the composer ends above the bar: " + JSON.stringify({ composerBox, barBox }));
  assert.ok(mainBox && mainBox.y + mainBox.height <= barBox.y + 0.5, "the main column ends where the bar starts");
  assert.ok(barBox.y + barBox.height <= 780 + 0.5, "the bar sits inside the viewport");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  assert.equal(await page.getByRole("button", { name: "Threads", exact: true }).count(), 1, "the header's Threads button is gone");
  assert.equal(await page.getByRole("button", { name: "Menu", exact: true }).count(), 1, "the sidebar Menu is hidden");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "phone-nav-360-chat.png") });

  const decisions = bar.getByRole("button", { name: /^Decisions/ });
  await decisions.tap();
  await page.getByRole("region", { name: "Decision inbox" }).waitFor();
  assert.equal(await decisions.getAttribute("aria-current"), "page");
  assert.equal(await bar.getByRole("button", { name: "Tasks", exact: true }).count(), 0, "no Tasks without a project");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "phone-nav-360-inbox.png") });

  const threads = bar.getByRole("button", { name: "Threads", exact: true });
  await threads.tap();
  await page.getByRole("complementary", { name: "Projects and threads" }).waitFor();
  assert.equal(await threads.getAttribute("aria-current"), "page");
  assert.equal(await decisions.getAttribute("aria-current"), null);
});

test("the bar's Tasks opens the board and Menu opens the app menu", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }, { level: "project" });
  const bar = page.getByRole("navigation", { name: "Sections" });
  const tasks = bar.getByRole("button", { name: "Tasks", exact: true });
  await tasks.tap();
  await page.getByRole("heading", { name: "Tasks", exact: true, level: 1 }).waitFor();
  assert.equal(await tasks.getAttribute("aria-current"), "page");
  await bar.getByRole("button", { name: "Menu", exact: true }).tap();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  assert.ok(await menu.getByRole("menuitem", { name: /^Decision inbox/ }).isVisible());
});

test("at desktop width the bar is absent and the sidebar's Decisions button opens the inbox", browserTest, async (t) => {
  const { page } = await open(t, { viewport: { width: 1280, height: 860 } }, { level: "project" });
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Sections" }).count(), 0, "no bottom bar");
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });
  const button = sidebar.getByRole("button", { name: /^Decisions/ });
  assert.equal(await button.getAttribute("aria-current"), null);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "decisions-sidebar-desktop.png") });
  await button.click();
  await page.getByRole("region", { name: "Decision inbox" }).waitFor();
  assert.equal(await button.getAttribute("aria-current"), "page");
  assert.ok(await sidebar.getByRole("button", { name: "Menu", exact: true }).isVisible(), "the footer Menu stays on desktop");
});
