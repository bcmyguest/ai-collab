/**
 * The demo story: the operator asks two agents for a calculator, watches one work, runs a review pattern, answers a task
 * decision and gets pinged when it's done, all from a phone.
 * Every row comes from the real system: hook processes with fake payloads, lib/messaging.ts sendMessage, the
 * Next.js UI. Selectors use roles, labels and text; optional beats (approval card, Home) are skipped when absent.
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
const TESTS = "▶ calculator\n  ✔ adds 2 + 3 (0.4ms)\n  ✔ multiplies 12 × 7 (0.1ms)\n  ✔ divides by zero → ∞ (0.1ms)\n  ✔ chains 1 + 2 × 3 (0.1ms)\n  ✔ clears with C (0.1ms)\n  ✔ toggles sign ± (0.1ms)\nℹ tests 6\nℹ pass 6\nℹ fail 0";

const DECISION = { text: "Should C clear only the last entry, or everything?", options: ["Clear everything", "Last entry; AC clears all"], pick: "Clear everything" };

// The demo project's task store: one open question for the operator, the rest across the board.
function taskStore(owner) {
  const at = Date.now() - 600_000;
  const task = (id, title, status, priority, extra = {}) => ({ id, title, status, priority, blockers: [], progress: [], created: at, updated: at, ...extra });
  return { v: 1, tasks: [
    task("calc-clear-key", "Decide what the C key clears", "open", "P1", { owner, question: { text: DECISION.text, by: owner, at, options: DECISION.options } }),
    task("calc-keyboard", "Keyboard input for calc.html", "building", "P1", { owner, progress: [{ at, by: owner, text: "Digits and operators wired; Enter next" }] }),
    task("calc-tests", "Tests for every operator", "done", "P2", { progress: [{ at, by: owner, text: "6/6 pass" }] }),
    task("calc-history", "Show the last five results", "open", "P3", { blockers: ["calc-keyboard"] }),
  ] };
}

// Runs the scenario; rec records camera, caption and speed marks against the live screencast.
export async function scenario({ page, rec, agents, fake, screenshot, project, pings, runs, writeTasks }) {
  const { claude, codex } = agents;
  const log = page.getByRole("log");
  const composer = page.getByLabel("Message", { exact: true });
  const skipped = [];

  // 1. Chat: a broadcast with two @mentions, picked from the mention list; ticks go ✓ → ✓✓ → read.
  rec.caption("Chat with your agents", "@mention a harness or a session");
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
  await rec.spotlight([reply], { left: true });
  await rec.wait(1000);

  // 2. Agent working: open Claude's session thread and stream its tool calls.
  rec.caption("Watch an agent work", "Live tool calls, results and code");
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
  await rec.spotlight([write], { anchor: "top", left: true });
  await rec.wait(1500);
  await rec.wide();
  await write.click();

  // 3. Pattern: a fix-and-review run past its first handoff; the graph marks the active role and counts each handoff.
  rec.caption("Run a team as a pattern", "Roles and handoffs from a DOT graph");
  const started = await runs.start("fix-and-review", "Add keyboard input to calc.html");
  const run = await runs.advance(started, "scope", "Digits, operators, Enter and Escape");
  await page.evaluate((hash) => { location.hash = hash; }, "level=patterns&project=" + encodeURIComponent(project) + "&run=" + run.id);
  const graph = page.getByRole("img", { name: /graph/i }).or(page.locator("svg").filter({ has: page.locator("text") })).first();
  await page.getByText("active implementer").first().waitFor();
  await rec.wait(900);
  await rec.spotlight([graph], { anchor: "top" });
  await rec.wait(1600);
  await rec.wide();

  // 4. Tasks: the board puts the open question first; one tap answers it without starting an agent turn.
  rec.caption("Decide from the task board", "Agents ask; one tap answers");
  writeTasks(taskStore(claude.id));
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /^Tasks/ }).click();
  const needs = page.getByRole("region", { name: "Needs your decision" });
  await needs.waitFor();
  await rec.wait(800);
  await rec.spotlight([needs], { anchor: "top" });
  await rec.wait(1400);
  await needs.getByRole("button", { name: DECISION.pick }).click();
  await needs.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await rec.wide();
  await rec.wait(1200);

  // 5. Ping: Claude answers the direct message with a screenshot; the UI's push becomes a banner; a tap opens the thread.
  rec.caption("Get pinged when it's done", "Push for replies, questions and approvals");
  const before = pings.shown.length;
  await claude.reply(PING_ASK, "Done ✨ calculator built, 6/6 tests pass. 12 × 7 = 84 on the live page:", { attachment: screenshot });
  const ping = page.locator("#demo-ping");
  await ping.waitFor({ timeout: 8000 });
  await rec.wait(400);
  await rec.spotlight([ping]);
  await rec.wait(1500);
  await rec.wide();
  // Tap the banner; once it has slid away, open the same link the notification carries.
  const url = pings.shown.at(-1)?.url;
  if (!(await ping.click({ timeout: 1000 }).then(() => true, () => false)) && pings.shown.length > before && url) {
    await page.evaluate((hash) => { location.hash = hash; }, url.slice(url.indexOf("#")));
  }
  rec.caption("Screenshots, inline", "Agents attach images to their messages");
  const image = log.locator("img[src]").last();
  await image.waitFor();
  await image.evaluate((img) => img.complete || new Promise((resolve) => { img.onload = resolve; img.onerror = resolve; }));
  await rec.wait(500);
  await image.scrollIntoViewIfNeeded();
  await rec.spotlight([image]);
  await rec.wait(1600);
  await rec.wide();

  // 6a. Optional: an approval card answered with Allow, when this build has phone approvals.
  if (!(await approval({ page, rec, claude, fake, project }))) skipped.push("approval card");

  // 6b. Optional: the Threads list of every session.
  rec.caption("Everything at a glance", "Who is online, working, or waiting");
  if (!(await overview(page))) skipped.push("overview");
  await rec.wait(1800);
  return { skipped };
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

// A real PermissionRequest hook blocks until the operator taps Allow; returns false when no card appears.
async function approval({ page, rec, claude, fake, project }) {
  fake.inject(broadcastTopic(project), JSON.stringify({ v: 1, kind: "mode", from: "operator", mode: "on", ts: Date.now() }));
  const decision = claude.run({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "git commit -am \"feat: calculator\"", description: "Commit the calculator" } });
  const allow = page.getByRole("button", { name: "Allow", exact: true }).last();
  // The approval's push arrives first; the banner shows it, then the card is answered in the project chat.
  const ping = page.locator("#demo-ping");
  if (await ping.waitFor({ timeout: 6000 }).then(() => true, () => false)) {
    rec.caption("Approve from anywhere", "Allow or deny a tool call");
    await rec.wait(300);
    await rec.spotlight([ping]);
    await rec.wait(1400);
    await rec.wide();
    await ping.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  }
  await goProject(page, project);
  if (!(await allow.waitFor({ timeout: 8000 }).then(() => true, () => false))) return false;
  await allow.scrollIntoViewIfNeeded();
  await rec.wait(300);
  rec.caption("Approve from anywhere", "Allow or deny a tool call");
  const card = page.locator("[data-card=approval]").last();
  await rec.spotlight([(await card.count()) ? card : allow]);
  await rec.wait(1100);
  await allow.click();
  // A hook that never sees the verified answer must not hang the recording.
  await Promise.race([decision, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  await page.getByText(/allowed/i).last().waitFor({ timeout: 5000 }).catch(() => {});
  await rec.wait(1200);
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
