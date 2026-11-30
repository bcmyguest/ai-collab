// The thread view in the browser (docs/threads.md "Thread view"): a thread row opens the thread chat with its title
// in the header and its channel posts in the feed; a session returns to its thread; the phone switcher jumps between
// the thread's agents.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { threadTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

const browserTest = { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1", timeout: 60_000 };

test("a thread row opens the thread chat: title in the header, channel posts in the feed, and a way back from a session", browserTest, async (t) => {
  const fixture = await phoneFixture({ threads: true, peers: "claude,codex,cursor,opencode" });
  t.after(() => fixture.close());
  const [thread] = fixture.threads;
  const [lead, child] = thread.sessions;
  const topic = threadTopic(fixture.project, thread.id);
  const at = new Date().toISOString();
  fixture.inject(topic, JSON.stringify({ v: 1, kind: "msg", from: "operator", to: `thread:${thread.id}`, ts: at, body: "Merge once the build is green", threadId: thread.id }));
  fixture.inject(topic, JSON.stringify({ v: 1, kind: "msg", from: lead.split("#")[0], session: lead.split("#")[1], to: `thread:${thread.id}`, ts: at, body: "Rebased, waiting on CI", threadId: thread.id }));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(fixture.url + "/#project=" + fixture.project + "&level=project");
  const sidebar = page.getByRole("complementary", { name: "Projects and threads" });

  // The row opens the thread view, not one agent's session.
  await sidebar.locator(`[data-thread="${thread.id}"]`).click();
  await page.getByRole("heading", { level: 1, name: "UI redesign" }).waitFor();
  assert.match(page.url(), /level=thread&thread=/);
  // The place line sits under the title: worktree folder and branch.
  await page.locator("main header [data-place='switchover-plan']").waitFor();
  assert.equal(await page.locator("main header [data-place='switchover-plan']").textContent(), "switchover-plan · feat/ui-redesign-v2");
  // The feed holds the channel posts, operator and agent, oldest first.
  const feed = page.locator("main");
  await feed.getByText("Merge once the build is green").waitFor();
  await feed.getByText("Rebased, waiting on CI").waitFor();
  // The composer posts to the channel.
  await page.getByText("Everyone listening in UI redesign").waitFor();

  // A session under the thread opens its chat: the agent names the header, the thread sits beside it as the way back.
  await sidebar.locator(`[data-session="${lead}"]`).click();
  await page.waitForFunction(session => location.hash.includes(encodeURIComponent(session)), lead);
  await page.getByRole("heading", { level: 1, name: /Redesign lead/ }).waitFor();
  const backToThread = page.getByRole("button", { name: "Open the thread chat: UI redesign" });
  await backToThread.waitFor();
  await backToThread.click();
  await page.getByRole("heading", { level: 1, name: "UI redesign" }).waitFor();

  // On a phone the up/down switcher jumps between the thread's agents.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Switch agent" }).click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await menu.getByRole("menuitem", { name: /Check contrast/ }).click();
  await page.waitForFunction(session => location.hash.includes(encodeURIComponent(session)), child);
  assert.match(page.url(), /level=session/);
});
