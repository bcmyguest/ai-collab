import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { publishActivity } from "../lib/activity.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { readLessons } from "../lib/lessons.ts";
import { reflectSweep } from "../lib/reflect.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const NATIVE = "ses_sandboxonly0000000000";
const LABEL = sessionLabel(NATIVE);
const NOW = Date.now();

// An OpenShell session's transcript stays in its sandbox: the registry names an OpenCode session id the host's
// store never saw. Its steps are still on the project's activity topic.
async function sandboxedEnd(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const root = tempDir(t, "reflect-bus-");
  const projectRoot = join(root, "proj");
  mkdirSync(projectRoot, { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
    AI_COLLAB_STATE_DIR: join(root, "state"), AI_COLLAB_URL: fake.url, AI_COLLAB_PEERS: "opencode,cursor", AI_COLLAB_ACTIVITY: "on", AI_COLLAB_TIMEOUT_MS: "2000",
  };
  mkdirSync(join(env.XDG_CONFIG_HOME, "ai-collab"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "ai-collab", "projects.json"), JSON.stringify([{ root: projectRoot, project: "proj" }]));
  const address = `opencode#${LABEL}`;
  mkdirSync(join(env.AI_COLLAB_STATE_DIR, "proj", "registry"), { recursive: true });
  writeFileSync(join(env.AI_COLLAB_STATE_DIR, "proj", "registry", `${address}.json`), JSON.stringify({
    id: address, sessionId: NATIVE, cwd: projectRoot, harness: "opencode", event: "ended", seenAt: NOW - 60_000, sandbox: true,
  }));
  const bus = { ...loadConfig({ ...env, AI_COLLAB_PROJECT: "proj", AI_COLLAB_PEER: "opencode" }, { cwd: projectRoot }), session: LABEL };
  return { env, bus, address };
}

test("a sandboxed session with no host transcript is reflected from its bus activity", async (t) => {
  const { env, bus } = await sandboxedEnd(t);
  await publishActivity(bus, "opencode", [
    { type: "prompt", input: "make CI pass without bench/realvuln\n<ai-collab-lessons>When x: y</ai-collab-lessons>" },
    { type: "tool_call", tool: "shell", input: { command: "pytest -q" }, callId: "c1" },
    { type: "error", tool: "shell", output: "FileNotFoundError: bench/realvuln/config/cwe-families.json", callId: "c1" },
    { type: "text", output: "Marked the realvuln tests as artifacts; CI passes.", callId: "m1" },
  ]);
  let prompt = "";
  const run = async (_file, args) => {
    prompt = args.join(" ");
    return { code: 0, stdout: JSON.stringify([{ cue: "tests read untracked bench data", lesson: "mark them artifacts", evidence: "FileNotFoundError on bench/realvuln" }]), stderr: "" };
  };

  assert.deepEqual(await reflectSweep({ env, now: () => NOW, run }), { reflected: 1, stored: 1, failed: 0 });
  assert.match(prompt, /operator: make CI pass without bench\/realvuln/);
  assert.match(prompt, /tool error: shell FileNotFoundError/);
  assert.match(prompt, /assistant: Marked the realvuln tests as artifacts; CI passes\.$/);
  assert.doesNotMatch(prompt, /When x: y/, "the start's lesson note is not read back");
  assert.deepEqual(readLessons(join(env.AI_COLLAB_STATE_DIR, "proj", "harness-lessons", "opencode")).map((l) => l.lesson), ["mark them artifacts"]);
});

test("an OpenCode reflector runs in the read-only plan agent", async (t) => {
  const { env, bus } = await sandboxedEnd(t);
  await publishActivity(bus, "opencode", [{ type: "prompt", input: "fix it" }]);
  const calls = [];
  const run = async (file, args) => { calls.push([file, args]); return { code: 0, stdout: "[]", stderr: "" }; };
  await reflectSweep({ env: { ...env, AI_COLLAB_REFLECT_MODEL: "opencode:halogen/halogen-qwen3.8-flash-next" }, now: () => NOW, run });
  assert.equal(calls.length, 1);
  const [, args] = calls[0];
  assert.deepEqual(args.slice(0, -1), ["run", "-m", "halogen/halogen-qwen3.8-flash-next", "--agent", "plan"]);
  assert.match(args.at(-1), /operator: fix it/);
});

test("a session with neither a transcript nor bus activity is still no-transcript", async (t) => {
  const { env } = await sandboxedEnd(t);
  let calls = 0;
  const lines = [];
  const result = await reflectSweep({ env, now: () => NOW, run: async () => { calls += 1; return { code: 0, stdout: "[]", stderr: "" }; }, log: (line) => lines.push(line) });
  assert.deepEqual(result, { reflected: 1, stored: 0, failed: 0 });
  assert.equal(calls, 0);
  assert.match(lines.join("\n"), new RegExp(`opencode#${LABEL} no-transcript`));
});
