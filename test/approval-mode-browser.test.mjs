import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const APPROVAL_ID = "0123456789ab";
// Set AI_COLLAB_SCREENSHOTS to a directory to keep the card and Actions screenshots at both widths.
const SHOTS = process.env.AI_COLLAB_SCREENSHOTS || "";
const WIDTHS = [{ name: "360", viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true }, { name: "desktop", viewport: { width: 1280, height: 860 } }];

// The fixture session as a runner-owned Claude session in supervised mode, with an open owned permission request.
async function ownedApproval(fixture) {
  const label = fixture.address.split("#")[1];
  const dir = join(fixture.stateDir, fixture.project, "owned");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, label + ".json"), JSON.stringify({ v: 1, label, address: fixture.address, harness: "claude", project: fixture.project,
    place: "folder", permissionMode: "supervised", status: "idle" }));
  fixture.inject(fixture.broadcast[0], JSON.stringify({ v: 1, kind: "approval", from: "claude", session: label, harness: "claude", owned: true,
    id: APPROVAL_ID, tool: "Bash", summary: "npm test -- approval-mode", expiresAt: Date.now() + 600_000 }));
}

// The page scrolls no wider than its viewport, and an open menu's box stays inside it.
async function fits(page, menu, width) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, "no sideways scroll");
  const box = await menu.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= width + 0.5, "menu inside the viewport: " + JSON.stringify(box));
}

// Resolves once the menu's open animation (the phone sheet slides up) has finished.
async function settled(menu) {
  await menu.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished)));
}

// Every visible menu item is at least 44 pixels tall on a phone.
async function tall(menu) {
  const heights = await menu.getByRole("menuitem").evaluateAll(nodes => nodes.filter(node => node.offsetParent).map(node => node.getBoundingClientRect().height));
  assert.ok(heights.length && heights.every(height => height >= 44), "44 px items: " + heights.join(","));
}

for (const width of WIDTHS) {
  test("an owned approval card offers the session's modes, and the composer's Actions lists its commands · " + width.name, {
    skip: process.env.AI_COLLAB_BROWSER_TEST !== "1",
    timeout: 60_000,
  }, async (t) => {
    const fixture = await phoneFixture();
    t.after(() => fixture.close());
    await ownedApproval(fixture);
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    t.after(() => browser.close());
    const { name, ...options } = width;
    const page = await (await browser.newContext(options)).newPage();
    await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "session", harness: "claude", session: fixture.address }));

    const trigger = page.getByRole("button", { name: "Permission mode: supervised. Change it" });
    await trigger.waitFor();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    const modes = page.getByRole("menu").filter({ hasText: "Permission mode · this session" });
    await modes.waitFor();
    await settled(modes);
    const items = await modes.getByRole("menuitem").evaluateAll(nodes => nodes.map(node => node.querySelector(".font-medium")?.textContent));
    assert.deepEqual(items, ["supervised", "accept-edits", "auto", "Allow and switch to auto"]);
    if (name === "360") { await fits(page, modes, 360); await tall(modes); }
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "approval-mode-menu-" + name + ".png") });
    // The fixture session has no native session ID, so /mode fails and the request stays open to answer.
    const auto = modes.getByRole("menuitem", { name: /^auto/ });
    await (options.hasTouch ? auto.tap() : auto.click());
    await page.getByText(/Missing a verified native session ID/).first().waitFor();
    assert.ok(await page.getByRole("button", { name: "Allow", exact: true }).isVisible());

    await page.getByRole("button", { name: "Actions: slash commands for this session" }).click();
    const actions = page.getByRole("menu").filter({ hasText: "Commands for this session" });
    await actions.waitFor();
    await settled(actions);
    for (const text of ["/compact", "/mode", "/afk · off", "Not available for claude", "/clear"]) assert.ok(await actions.getByText(text, { exact: true }).first().isVisible(), text);
    assert.equal(await actions.getByRole("menuitem", { name: /^\/clear/ }).getAttribute("aria-disabled"), "true");
    if (name === "360") { await fits(page, actions, 360); await tall(actions); await fits(page, page.getByRole("button", { name: "Actions: slash commands for this session" }), 360); }
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "composer-actions-" + name + ".png") });
    const mode = actions.getByRole("menuitem", { name: /^\/mode / });
    await (options.hasTouch ? mode.tap() : mode.click());
    const values = page.getByRole("menu", { name: /^\/mode / });
    await values.waitFor();
    await settled(values);
    assert.ok(await values.getByText("accept-edits", { exact: true }).isVisible());
    if (name === "360") { await fits(page, values, 360); await tall(values); }
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "composer-actions-mode-" + name + ".png") });
  });
}
