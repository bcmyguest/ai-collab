/**
 * The demo story, from the operator's side: ask Claude for a calculator in chat, watch it work, then let push
 * notifications lead the way. A question pings the phone and one tap opens it to answer; an approval pings and gets
 * Allow; the "done" ping opens the reply with a screenshot; the Threads list closes on every session at a glance.
 * Every row comes from the real system: hook processes with fake payloads, lib/messaging.ts sendMessage, the
 * Next.js UI. Selectors use roles, labels and text; optional beats (approval card, Threads) are skipped when absent.
 * Each focal element is scrolled whole into its scroll area; one that cannot fit is listed in the result's clipped.
 */
import { broadcastTopic } from "../../lib/config.ts";

const PROMPT = ["@cl", "@claude", " build a small calculator app; ", "@co", "@codex", " write its tests"];
const CALC_SOURCE = `<output aria-label="Display">0</output>
<div class="keys"><button>7</button><button class="op">×</button></div>
<script>
  const apply = { "+": (a, b) => a + b, "×": (a, b) => a * b };
</script>`;
const PING_ASK = "ping me when it's done";
// The queued ping waits on delivery for several seconds; play it fast enough to read as a beat, not a stall.
const IDLE_FAST = 12;
// Claude's AskUserQuestion: the PreToolUse hook puts it on the phone as a choice card and a push.
const DECISION = {
  question: "Should C clear only the last entry, or everything?", header: "C key", pick: "Clear everything",
  options: [{ label: "Clear everything", description: "Like a pocket calculator" }, { label: "Last entry only", description: "AC clears all" }],
};
const COMMIT = "git commit -am \"feat: calculator\"";

// Runs the scenario; rec records camera, caption and speed marks against the live screencast.
export async function scenario({ page, rec, agents, fake, screenshot, project, pings }) {
  const { claude, codex } = agents;
  const log = page.getByRole("log");
  const composer = page.getByLabel("Message", { exact: true });
  const skipped = [], clipped = [];
  const show = (name, locators) => reveal(page, rec, locators).then((ok) => { if (!ok) clipped.push(name); });

  // 1. Ask: a broadcast with two @mentions, picked from the mention list; ticks go ✓ → ✓✓ → read.
  rec.caption("Ask your agents", "@mention them in the project chat");
  // Both sessions report first, so @claude and @codex go to them directly instead of starting new ones.
  await claude.run({ hook_event_name: "SessionStart", source: "startup" }, true);
  await codex.run({ hook_event_name: "SessionStart", source: "startup" }, true);
  await composer.waitFor();
  await rec.wait(600);
  await composer.click();
  await rec.fast(async () => {
    for (let i = 0; i < PROMPT.length; i++) {
      const part = PROMPT[i];
      if (part.startsWith("@") && PROMPT[i + 1]?.startsWith("@")) {
        await composer.pressSequentially(part, { delay: 90 });
        const full = PROMPT[++i];
        const picker = page.getByRole("listbox", { name: /mention/i });
        if (await picker.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
          await rec.wait(900);
          // Prefer the harness entry ("@claude") over a session ("@claude#…").
          const option = picker.getByRole("option").filter({ hasText: new RegExp(full + "(?!#)") }).first();
          if (await option.count()) await option.click(); else await page.keyboard.press("Tab");
        } else await composer.pressSequentially(full.slice(part.length) + " ", { delay: 60 });
        // The picker inserts "@name "; drop the extra space before the next typed chunk.
        if ((await composer.inputValue()).endsWith(" ")) await page.keyboard.press("Backspace");
        continue;
      }
      await composer.pressSequentially(part, { delay: 40 });
    }
  });
  await rec.wait(300);
  await page.getByRole("button", { name: /^Send · / }).click();
  const sent = log.getByText("build a small calculator app", { exact: false }).last();
  await sent.waitFor();
  const state = log.getByRole("img", { name: /^(Sent|Delivered|Read)$/ }).last();
  await state.waitFor({ timeout: 5000 }).catch(() => {});
  await rec.focus([state.locator("xpath=.."), state], { zoom: 2.3 });
  await rec.wait(600);
  await rec.fast(async () => {
    await claude.run({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: "/work/calc-demo/package.json" }, tool_use_id: "t_pkg" }, true);
  });
  await rec.wait(700);
  await rec.fast(async () => {
    await claude.run({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/work/calc-demo/package.json" }, tool_response: { type: "text", file: { filePath: "/work/calc-demo/package.json", content: "{ \"scripts\": { \"test\": \"node --test\" } }" } }, tool_use_id: "t_pkg" }, true);
    await claude.run({ hook_event_name: "UserPromptSubmit", prompt: "build a small calculator app" });
    await codex.run({ hook_event_name: "UserPromptSubmit", turn_id: "t1", prompt: "write the calculator tests" });
  });
  await rec.wait(900);
  await rec.wide();
  await claude.say("On it: one `calc.html`, no build step. I'll post a screenshot when it runs.");
  const reply = log.getByText("On it: one", { exact: false }).last();
  await reply.waitFor();
  await show("Claude's reply", [reply]);
  await rec.spotlight([reply], { left: true });
  await rec.wait(1000);

  // 2. Watch: open Claude's session thread and stream its tool calls.
  rec.caption("Watch it work", "Live tool calls, results and code");
  await rec.wide();
  await log.getByRole("button", { name: "Open " + claude.id, exact: true }).last().click();
  await composer.waitFor();
  // A direct message in the session: Claude answers it later, and that answer pings the phone.
  await rec.fast(async () => {
    await composer.click();
    await composer.pressSequentially(PING_ASK, { delay: 35 });
    await page.getByRole("button", { name: /^Send · / }).click();
    await claude.receive(PING_ASK);
    await log.getByText(PING_ASK).last().waitFor();
  }, IDLE_FAST);
  await rec.wait(500);
  await log.getByText(PING_ASK).last().waitFor();
  await rec.fast(async () => {
    await claude.run({ hook_event_name: "MessageDisplay", message_id: "m1", index: 0, final: true, delta: "I'll write the page, then run the tests." }, true);
    await claude.run({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: "/work/calc-demo/calc.html", content: CALC_SOURCE }, tool_use_id: "t_write" }, true);
  });
  const write = log.getByLabel("Tool call Write").last();
  await write.waitFor();
  await page.getByRole("status").filter({ hasText: /working/i }).waitFor({ timeout: 3000 }).catch(() => {});
  await rec.wait(800);
  await rec.fast(() => claude.run({ hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: "/work/calc-demo/calc.html", content: CALC_SOURCE }, tool_response: { type: "create", filePath: "/work/calc-demo/calc.html" }, tool_use_id: "t_write" }, true));
  await write.click();
  await rec.wait(300);
  await show("Write tool call", [write]);
  await rec.spotlight([write], { anchor: "top", left: true });
  await rec.wait(1500);
  await rec.wide();
  await write.click();
  // The operator leaves the thread; from here on, notifications bring them back.
  await goProject(page, project);
  await rec.wait(600);

  // 3. A question: Claude's AskUserQuestion pings the phone; a tap on the banner opens its thread at the choice card.
  // The phone answers questions and approvals only in AFK mode, as when the operator is away from the terminal.
  fake.inject(broadcastTopic(project), JSON.stringify({ v: 1, kind: "mode", from: "operator", mode: "on", ts: Date.now() }));
  rec.caption("Your phone asks", "Tap the ping, tap an answer");
  let since = pings.shown.length;
  const asked = claude.run({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "t_ask",
    tool_input: { questions: [{ question: DECISION.question, header: DECISION.header, multiSelect: false, options: DECISION.options }] } });
  await tapPing({ page, rec, pings, project, since });
  const choice = page.getByRole("radio", { name: DECISION.pick }).last();
  if (await choice.waitFor({ timeout: 8000 }).then(() => true, () => false)) {
    const card = page.locator("[data-surface], [data-card=choice]").filter({ has: choice }).last();
    const submit = card.getByRole("button", { name: "Submit", exact: true });
    await show("choice card", [(await card.count()) ? card : choice, submit]);
    await rec.wait(900);
    await choice.click();
    await rec.wait(500);
    await submit.click();
    await Promise.race([asked, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    await rec.wait(1100);
  } else skipped.push("choice card");

  // 4. An approval: the commit's permission request pings; the tap opens the card and Allow lets it run.
  if (!(await approval({ page, rec, claude, pings, project, show }))) skipped.push("approval card");

  // 5. Done: Claude answers the direct message with a screenshot; that ping opens the reply.
  rec.caption("Pinged when it's done", "With a screenshot of the result");
  since = pings.shown.length;
  await claude.reply(PING_ASK, "Done ✨ calculator built, 6/6 tests pass. 12 × 7 = 84 on the live page:", { attachment: screenshot });
  await tapPing({ page, rec, pings, project, since });
  const image = log.locator("img[src]").last();
  await image.waitFor();
  await image.evaluate((img) => img.complete || new Promise((resolve) => { img.onload = resolve; img.onerror = resolve; }));
  await rec.wait(300);
  await show("screenshot reply", [log.getByText("Done ✨", { exact: false }).last(), image]);
  await rec.spotlight([image]);
  await rec.wait(1600);
  await rec.wide();

  // 6. The Threads list of every session.
  rec.caption("Everything at a glance", "Who is online, working, or waiting");
  if (!(await overview(page))) skipped.push("overview");
  await rec.wait(1800);
  return { skipped, clipped };
}

// Opens the project chat through the Projects menu, falling back to the URL hash.
async function goProject(page, project) {
  try {
    await page.getByRole("button", { name: "Projects", exact: true }).click({ timeout: 2000 });
    await page.getByRole("dialog").getByRole("button", { name: project, exact: true }).click({ timeout: 2000 });
  } catch {
    await page.keyboard.press("Escape").catch(() => {});
    await page.evaluate((name) => { location.hash = "project=" + encodeURIComponent(name); }, project);
  }
}

// Holds on the push banner, then taps it to open its thread; with no banner, opens the link of the first push after
// since (a pings.shown length), else the project chat.
async function tapPing({ page, rec, pings, project, since }) {
  const ping = page.locator("#demo-ping");
  if (await ping.waitFor({ timeout: 8000 }).then(() => true, () => false)) {
    await rec.wait(400);
    await rec.spotlight([ping]);
    await rec.wait(900);
    if (await ping.click({ timeout: 1000 }).then(() => true, () => false)) return true;
  }
  const url = pings.shown[since]?.url;
  if (url) await page.evaluate((hash) => { location.hash = hash; }, url.slice(url.indexOf("#")));
  else await goProject(page, project);
  return false;
}

// Scrolls the nearest scroll area so the union of locators sits whole inside it, centred when it fits, top-aligned when
// taller; resolves false when part of it is still outside the visible screen.
async function reveal(page, rec, locators) {
  const handles = (await Promise.all(locators.map((l) => l.elementHandle({ timeout: 2000 }).catch(() => null)))).filter(Boolean);
  if (!handles.length) return false;
  const measure = ([els, scroll]) => {
    const rects = els.map((el) => el.getBoundingClientRect());
    const top = Math.min(...rects.map((r) => r.top)), bottom = Math.max(...rects.map((r) => r.bottom));
    let area = els[0].parentElement;
    while (area && !(area.scrollHeight > area.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;
    const frame = area ? area.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    // A fixed or sticky bar (header, composer) over the area's edge hides what sits under it.
    const covered = (y) => { const hit = document.elementFromPoint(innerWidth / 2, y); return hit && !(area || document.body).contains(hit) ? hit.getBoundingClientRect() : null; };
    let viewTop = Math.max(frame.top, 0), viewBottom = Math.min(frame.bottom, innerHeight);
    const over = covered(viewTop + 1), under = covered(viewBottom - 1);
    if (over) viewTop = Math.max(viewTop, over.bottom);
    if (under) viewBottom = Math.min(viewBottom, under.top);
    const pad = 12;
    if (scroll) {
      const room = viewBottom - viewTop - 2 * pad;
      const delta = bottom - top <= room ? (top + bottom) / 2 - (viewTop + viewBottom) / 2 : top - viewTop - pad;
      if (Math.abs(delta) > 1) (area || document.scrollingElement).scrollBy({ top: delta, behavior: "smooth" });
      return true;
    }
    return top >= viewTop - 1 && bottom <= viewBottom + 1;
  };
  await page.evaluate(measure, [handles, true]).catch(() => {});
  await rec.wait(450);
  return page.evaluate(measure, [handles, false]).catch(() => false);
}

// A real PermissionRequest hook blocks until the operator taps Allow; returns false when no card appears.
async function approval({ page, rec, claude, pings, project, show }) {
  const since = pings.shown.length;
  const decision = claude.run({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: COMMIT, description: "Commit the calculator" } });
  rec.caption("Approve from anywhere", "Allow the commit from the ping");
  await tapPing({ page, rec, pings, project, since });
  const allow = page.getByRole("button", { name: "Allow", exact: true }).last();
  if (!(await allow.waitFor({ timeout: 8000 }).then(() => true, () => false))) return false;
  const card = page.locator("[data-surface], [data-card=approval]").filter({ has: allow }).last();
  await show("approval card", [(await card.count()) ? card : allow]);
  await rec.spotlight([(await card.count()) ? card : allow]);
  await rec.wait(900);
  await allow.click();
  // A hook that never sees the verified answer must not hang the recording.
  await Promise.race([decision, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  await page.getByText(/allowed/i).last().waitFor({ timeout: 5000 }).catch(() => {});
  await rec.wait(1100);
  await rec.wide();
  return true;
}

// Shows the Threads list: every session with its harness, state and last line; false when the bar has no Threads button.
async function overview(page) {
  const threads = page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /^Threads/ });
  if (!(await threads.count())) return false;
  await threads.click();
  return true;
}
