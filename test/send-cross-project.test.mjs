import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { inboxTopic, loadConfig } from "../lib/config.ts";
import { claimInbox, sendMessage, sessionProject } from "../lib/messaging.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const PARENT = "00000000000000a1";
const CHILD = "00000000000000b2";

function register(stateDir, project, address) {
  mkdirSync(join(stateDir, project, "registry"), { recursive: true });
  writeFileSync(join(stateDir, project, "registry", `${address}.json`), JSON.stringify({ id: address }));
}

// A parent in project "demo" spawned a child that works in project "other"; both share one state dir.
async function twoProjects(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const stateDir = tempDir(t, "xproj-");
  const parent = { ...loadConfig(peerEnv(fake, { peer: "alice", stateDir })), session: PARENT };
  const child = { ...loadConfig(peerEnv(fake, { peer: "bob", stateDir, AI_COLLAB_PROJECT: "other" })), session: CHILD };
  register(stateDir, "demo", `alice#${PARENT}`);
  register(stateDir, "other", `bob#${CHILD}`);
  return { fake, stateDir, parent, child };
}

test("a message to a session registered in another project reaches that project's inbox, and its reply comes back", async (t) => {
  const { fake, parent, child } = await twoProjects(t);
  await sendMessage(parent, `bob#${CHILD}`, "rerun the CI command in a fresh clone", { urgent: true });
  assert.equal(fake.state.publishes.at(-1).topic, inboxTopic("other", "bob"));
  assert.deepEqual((await claimInbox(child)).map((m) => m.body), ["rerun the CI command in a fresh clone"]);

  await sendMessage(child, `alice#${PARENT}`, "done: ruff is clean");
  assert.equal(fake.state.publishes.at(-1).topic, inboxTopic("demo", "alice"));
  assert.deepEqual((await claimInbox(parent)).map((m) => m.body), ["done: ruff is clean"]);
});

test("sessionProject keeps the sender's project for a local, unknown or ambiguous session", (t) => {
  const stateDir = tempDir(t, "xproj-");
  register(stateDir, "demo", `bob#${CHILD}`);
  register(stateDir, "other", `bob#${CHILD}`);
  register(stateDir, "third", `carol#${PARENT}`);
  assert.equal(sessionProject({ stateDir, project: "demo" }, "bob", CHILD), "demo", "registered here");
  assert.equal(sessionProject({ stateDir, project: "fourth" }, "bob", CHILD), "fourth", "two other projects claim it");
  assert.equal(sessionProject({ stateDir, project: "demo" }, "carol", PARENT), "third");
  assert.equal(sessionProject({ stateDir, project: "demo" }, "dave", PARENT), "demo", "unknown everywhere");
  assert.equal(sessionProject({ stateDir: join(stateDir, "missing"), project: "demo" }, "carol", PARENT), "demo");
});
