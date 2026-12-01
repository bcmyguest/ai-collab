// The thread chat's agent strip (docs/threads.md "Thread view"): each session of the thread is a chip, on desktop and phone,
// and a chip opens that agent's own chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1", timeout: 60_000 };

test("a chip in the thread chat's agent strip opens that agent's chat", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const [thread] = fixture.threads;
  // The missing session has no card, so it gets no chip; the ended one keeps its chip to open its history.
  const [lead, child, gone] = thread.sessions;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport });
    await page.goto(fixture.url + "/#project=" + fixture.project + "&level=thread&thread=" + thread.id);
    const strip = page.getByRole("navigation", { name: "Agents in this thread" });
    await strip.waitFor();
    const chips = strip.locator("[data-thread-agent]");
    assert.deepEqual(await chips.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-thread-agent"))), [lead, child, gone]);
    await strip.locator(`[data-thread-agent="${child}"]`).click();
    await page.waitForFunction(session => location.hash.includes(encodeURIComponent(session)), child);
    assert.match(page.url(), /level=session/);
    // The session chat has no strip; its header links back to the thread.
    await page.getByRole("navigation", { name: "Agents in this thread" }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Open the thread chat: UI redesign" }).waitFor();
    await page.close();
  }
});
