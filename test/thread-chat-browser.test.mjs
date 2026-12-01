// The thread chat view (docs/threads.md "Thread view"): a sidebar thread row opens the thread's posts, the composer
// posts there, and a session's own chat stays a direct chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { inboxTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1", timeout: 60_000 };

test("a thread row opens the thread chat; an agent's chat is direct and never posts to the thread", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const [thread] = fixture.threads;
  const [lead, child] = thread.sessions;
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=session&harness=claude&session=" + encodeURIComponent(lead));

  // The thread row opens the thread level, titled by the thread.
  await page.locator(`button[data-thread="${thread.id}"]`).click();
  await page.waitForFunction(id => location.hash.includes("level=thread") && location.hash.includes("thread=" + id), thread.id);
  await page.getByRole("heading", { level: 1, name: "UI redesign" }).waitFor();

  // A post from the thread view lands in the feed.
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Thread view post");
  await page.getByRole("button", { name: "Send · Everyone listening in UI redesign" }).click();
  await page.waitForFunction(() => document.getElementById("composer")?.value === "", undefined, { timeout: 5000 });
  await page.getByText("Thread view post").first().waitFor();

  // The child subagent is muted by default. Its chat is a direct chat: the composer names the agent, never the thread,
  // and the message reaches that agent once, off the thread topic.
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=session&harness=codex&session=" + encodeURIComponent(child));
  await composer.fill("Direct to the child");
  const direct = page.getByRole("button", { name: /^Send · Direct to / });
  await direct.waitFor();
  assert.equal(await page.getByRole("button", { name: /Everyone listening/ }).count(), 0);
  await direct.click();
  await page.waitForFunction(() => document.getElementById("composer")?.value === "", undefined, { timeout: 5000 });
  const toChild = fixture.messageDeliveries("Direct to the child");
  assert.deepEqual(toChild, [[inboxTopic(fixture.project, "codex"), child.split("#")[1]]]);

  // The session header's thread name, beside the agent's name, leads back to the thread chat (9b739f88).
  await page.getByRole("button", { name: "Open the thread chat: UI redesign" }).click();
  await page.waitForFunction(() => location.hash.includes("level=thread"));
});
