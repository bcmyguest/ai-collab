// Restart injection: a spawned child cut by a runner restart resumes with its pad appended to the resume prompt,
// unless it started with the pad off (docs/roadmap.md stage 3, decision 5).
import test from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { updatePad } from "../lib/pad.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { gitRepo, makeRunner as makeCtxRunner, setup as setupCtx, until } from "./helpers/runner-ctx.mjs";

const CAPABILITIES = { places: ["folder", "worktree", "openshell"], openshellStarts: true };
const spawnInput = (prompt, parent, extra = {}) => ({ project: "demo", harness: "codex", prompt, place: "folder", managed: true, parent, spawn: true, system: false, ...extra });

// Starts a parent and a spawned child, cuts the child's first run, and boots a second runner on the same state.
// `prepare` runs between the two runners, so the test can write the child's pad or flag first.
async function restartMidRun(t, prompt, { stall = false, padOff = false, prepare = null } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const ctx = setupCtx(fake);
  gitRepo(ctx.root);
  t.after(() => rmSync(ctx.home, { recursive: true, force: true }));
  const firstAdapter = createFakeAdapter({ harness: "codex", capabilities: CAPABILITIES });
  let kill = null;
  if (stall) {
    const open = firstAdapter.open.bind(firstAdapter);
    firstAdapter.open = async (...args) => {
      const handle = await open(...args);
      const send = handle.send.bind(handle);
      handle.send = (message) => (message.text.startsWith(prompt) ? new Promise((_resolve, reject) => { kill = reject; }) : send(message));
      return handle;
    };
  }
  const first = makeCtxRunner(ctx, [firstAdapter]).runner;
  await first.boot();
  const parent = (await first.start({ project: "demo", harness: "codex", prompt: "parent", place: "folder" })).session;
  const { session } = await first.start(spawnInput(prompt, parent, padOff ? { pad: false } : {}));
  if (stall) {
    await until(() => kill, "stalled send");
    const stopping = first.stop();
    kill(new Error("harness killed"));
    await stopping;
  } else {
    await until(() => first.get(session).run, "run").finally(() => first.stop());
  }
  if (prepare) await prepare({ ctx, session });
  const adapter = createFakeAdapter({ harness: "codex", capabilities: CAPABILITIES });
  const second = makeCtxRunner(ctx, [adapter]).runner;
  t.after(() => second.stop());
  await second.boot();
  return { adapter, session };
}

// The resume prompt the second runner sends for the cut child.
async function resumeText(t, prompt, options) {
  const { adapter } = await restartMidRun(t, prompt, options);
  await until(() => adapter.calls.some((c) => c.op === "send" && c.text.startsWith("The runner restarted")), "resume send");
  return adapter.calls.find((c) => c.op === "send" && c.text.startsWith("The runner restarted")).text;
}

const writePad = (ctx, session) => {
  const label = session.split("#")[1];
  updatePad({ ...ctx.cfg, peer: "codex", session: label }, { label, sections: { objective: "finish the pad feature", plan: "run the tests" } });
};

test("a restart during run.wait resumes the child with its pad appended", async (t) => {
  const text = await resumeText(t, "hang until cut", { prepare: async ({ ctx, session }) => writePad(ctx, session) });
  assert.match(text, /^The runner restarted during your last turn/);
  assert.match(text, /## Objective\nfinish the pad feature/);
  assert.match(text, /## Remaining plan\nrun the tests/);
});

test("a restart before the harness accepted the prompt keeps the pad before the echoed input", async (t) => {
  const text = await resumeText(t, "stall before accepting", {
    stall: true,
    prepare: async ({ ctx, session }) => writePad(ctx, session),
  });
  assert.match(text, /^The runner restarted during your last turn/);
  assert.match(text, /## Objective\nfinish the pad feature/);
  assert.match(text, /in case it never arrived:\nstall before accepting/);
});

test("a child started with pad false restarts without the pad", async (t) => {
  const text = await resumeText(t, "hang until cut", {
    padOff: true,
    prepare: async ({ ctx, session }) => writePad(ctx, session),
  });
  assert.match(text, /^The runner restarted during your last turn/);
  assert.ok(!text.includes("finish the pad feature"), "the opted-out child gets no pad");
});
