// At phone width: an open ask_question stays under Decisions after its agent posts elsewhere, and Menu → Recent progress
// lists the agent's milestone posts with a link to its thread.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { encodeEnvelope } from "../lib/agui.ts";
import { broadcastTopic, inboxTopic } from "../lib/config.ts";
import { phoneFixture } from "../tools/smoke-ui.mjs";

// Set AI_COLLAB_SCREENSHOTS to a directory to keep the 390px Decisions and Recent progress views.
const SHOTS = process.env.AI_COLLAB_SCREENSHOTS || "";
const browserTest = { skip: process.env.AI_COLLAB_BROWSER_TEST !== "1", timeout: 90_000 };
const CARD = "dddddddddddd";

test("an open question stays in Decisions and Recent progress links each milestone to its thread", browserTest, async (t) => {
  const fixture = await phoneFixture({ peers: "claude", threads: true });
  t.after(() => fixture.close());
  const [peer, session] = fixture.address.split("#");
  const topic = broadcastTopic(fixture.project);
  const file = join(fixture.stateDir, fixture.project, "sessions", peer, session + ".questions.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ open: [{ id: CARD, important: false, askedAt: Date.now() }] }));
  fixture.inject(topic, JSON.stringify({ v: 1, kind: "approval", from: peer, session, harness: "claude", id: CARD, tool: "ask_question",
    summary: "Which leftovers should I clean up?", expiresAt: 0, questions: [{ question: "Which leftovers should I clean up?", header: "", multiSelect: true,
      options: [{ label: "Stuck eval" }, { label: "Old sessions" }, { label: "Leave both" }] }] }));
  await new Promise(resolve => setTimeout(resolve, 1100));
  // The asker moves on to other work: a peer message and two milestones.
  fixture.inject(inboxTopic(fixture.project, "codex"), encodeEnvelope("msg", { from: peer, session, to: "codex", ts: new Date().toISOString(), body: "Pushed the branch." }));
  fixture.inject(topic, encodeEnvelope("msg", { from: peer, session, to: "all", progress: true, priority: "fyi", ts: new Date().toISOString(), body: "Branch rebased; tests pass." }));
  fixture.inject(topic, encodeEnvelope("msg", { from: peer, session, to: "all", progress: true, priority: "fyi", ts: new Date().toISOString(), body: "PR #140 opened with screenshots." }));

  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  await page.goto(fixture.url + "/#" + new URLSearchParams({ project: fixture.project, level: "project" }));
  const bar = page.getByRole("navigation", { name: "Sections" });
  await bar.getByRole("button", { name: /^Decisions/ }).tap();
  const inbox = page.getByRole("region", { name: "Decision inbox" });
  const asked = inbox.getByText("Which leftovers should I clean up?").first();
  await asked.waitFor();
  await asked.scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "decisions-390.png") });

  await bar.getByRole("button", { name: "Menu", exact: true }).tap();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  // The phone menu slides up as a sheet; wait for it to settle before the shot and the tap.
  await page.waitForTimeout(800);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "menu-390.png") });
  await menu.getByRole("menuitem", { name: "Recent progress" }).click();
  const feed = page.getByRole("region", { name: "Recent progress" });
  await feed.getByText("PR #140 opened with screenshots.").waitFor();
  await page.getByRole("menu").waitFor({ state: "detached" });
  const items = await feed.getByRole("listitem").allTextContents();
  assert.match(items[0], /PR #140/, "newest first");
  assert.match(items[1], /tests pass/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "progress-390.png") });

  await feed.getByRole("listitem").first().getByRole("link").first().tap();
  await page.waitForURL(/level=(thread|session)/);
  assert.match(page.url(), fixture.threads.length ? /level=thread/ : /level=session/);
});
