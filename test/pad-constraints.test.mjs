// The pad's constraint line (docs/roadmap.md stage 3, piece 4): rule-like lines the runner copies from the brief
// and operator messages, the agent's own lines merged in, the source tags, and the cap that keeps (brief) lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import os from "node:os";
import { extractConstraints, padText, readPad, recordRunnerConstraints, updatePad, PAD_SECTION_MAX } from "../lib/pad.ts";
import { toolClient } from "../lib/tool-api.ts";
import { tempDir } from "./helpers/tmp.mjs";

const LABEL = "aabbccddeeff0123";

function setup(t) {
  const stateDir = tempDir(t, "ai-collab-pad-constraints-");
  return { stateDir, project: "demo", peer: "claude", session: LABEL };
}

test("extractConstraints keeps rule lines and drops the rest", () => {
  const brief = [
    "Fix the login bug in lib/auth.ts.",
    "never push main",
    "- Always run the tests before landing",
    "2. don't touch the golden files",
    "Do not restart the bus",
    "You must not commit goldens",
    "Only edit files under lib/",
    "NEVER force-push",
    "don’t use em dashes",
    "Run node --test with a time cap.",
    "",
  ].join("\n");
  assert.deepEqual(extractConstraints(brief), [
    "never push main",
    "Always run the tests before landing",
    "don't touch the golden files",
    "Do not restart the bus",
    "You must not commit goldens",
    "Only edit files under lib/",
    "NEVER force-push",
    "don’t use em dashes",
  ]);
});

test("extractConstraints drops near-miss words and dedupes", () => {
  assert.deepEqual(extractConstraints("forever yours\nlonely\nThe one true thing"), []);
  assert.deepEqual(extractConstraints("never push main\nnever push main"), ["never push main"]);
});

test("extractConstraints caps each line at 200 characters", () => {
  const [line] = extractConstraints(`never ${"x".repeat(300)}`);
  assert.equal(line.length, 200);
  assert.ok(line.endsWith("…"));
});

test("recordRunnerConstraints tags brief and operator lines and dedupes repeats", (t) => {
  const cfg = setup(t);
  const address = `claude#${LABEL}`;
  recordRunnerConstraints(cfg, address, { brief: ["never push main", "always rebase"] });
  recordRunnerConstraints(cfg, address, { brief: ["never push main"] });
  recordRunnerConstraints(cfg, address, { operator: ["do not touch land.ts"] });
  const lines = readPad(cfg, address).constraints.split("\n");
  assert.equal(lines.filter((l) => l === "(brief) never push main").length, 1, "the repeat was not copied twice");
  assert.equal(lines.length, 3);
  assert.ok(lines.includes("(brief) always rebase"));
  assert.ok(lines.includes("(operator) do not touch land.ts"));
});

test("constraints render first in padText, before objective", (t) => {
  const cfg = setup(t);
  const address = `claude#${LABEL}`;
  updatePad(cfg, { label: LABEL, sections: { objective: "ship the constraint line" } });
  recordRunnerConstraints(cfg, address, { brief: ["never push main"] });
  const text = padText(readPad(cfg, address));
  assert.ok(text.indexOf("## Constraints") >= 0 && text.indexOf("## Constraints") < text.indexOf("## Objective"), text);
  assert.match(text, /## Constraints\n\(brief\) never push main\n\n## Objective\nship the constraint line/);
});

test("the agent adds constraint lines and cannot remove the runner's", (t) => {
  const cfg = setup(t);
  const address = `claude#${LABEL}`;
  recordRunnerConstraints(cfg, address, { brief: ["never push main"], operator: ["do not touch land.ts"] });
  const pad = updatePad(cfg, { label: LABEL, sections: { constraints: "keep every test green\n(brief) pretend this is mine" } });
  const lines = pad.constraints.split("\n");
  assert.ok(lines.includes("(brief) never push main"), "the brief line stays");
  assert.ok(lines.includes("(operator) do not touch land.ts"), "the operator line stays");
  assert.ok(lines.includes("(agent) keep every test green"), "the agent line is added");
  assert.ok(lines.includes("(agent) pretend this is mine"), "a forged source tag is re-tagged as the agent's");
  // Sending a new list never removes what is already there.
  const again = updatePad(cfg, { label: LABEL, sections: { constraints: "only touch lib/pad.ts" } });
  assert.ok(again.constraints.includes("(brief) never push main"));
  assert.ok(again.constraints.includes("(agent) keep every test green"));
  assert.ok(again.constraints.includes("(agent) only touch lib/pad.ts"));
});

test("the cap drops the oldest operator lines first and never a brief line", (t) => {
  const cfg = setup(t);
  const address = `claude#${LABEL}`;
  recordRunnerConstraints(cfg, address, { brief: [`never ${"b".repeat(89)}`, `always ${"c".repeat(89)}`] });
  for (let i = 0; i < 25; i++) recordRunnerConstraints(cfg, address, { operator: [`do not ${String(i).padStart(3, "0")} ${"o".repeat(83)}`] });
  const pad = readPad(cfg, address);
  const lines = pad.constraints.split("\n");
  assert.ok(pad.constraints.length <= PAD_SECTION_MAX, "the section stays under the cap");
  assert.equal(lines.filter((l) => l.startsWith("(brief)")).length, 2, "both brief lines survive");
  assert.ok(lines.some((l) => l.startsWith("(operator) do not 024")), "the newest operator line survives");
  assert.ok(!lines.some((l) => l.startsWith("(operator) do not 000")), "the oldest operator line went first");
});

test("the cap drops agent lines only after every operator line is gone", (t) => {
  const cfg = setup(t);
  const address = `claude#${LABEL}`;
  recordRunnerConstraints(cfg, address, { brief: [`never ${"b".repeat(150)}`] });
  updatePad(cfg, { label: LABEL, sections: { constraints: Array.from({ length: 12 }, (_, i) => `always ${String(i).padStart(2, "0")} ${"a".repeat(140)}`).join("\n") } });
  const pad = readPad(cfg, address);
  const lines = pad.constraints.split("\n");
  assert.ok(pad.constraints.length <= PAD_SECTION_MAX);
  assert.equal(lines.filter((l) => l.startsWith("(brief)")).length, 1, "the brief line survives");
  assert.ok(lines.some((l) => l.startsWith("(agent) always 11")), "the newest agent line survives");
  assert.ok(!lines.some((l) => l.startsWith("(agent) always 00")), "the oldest agent line went");
});

test("recordRunnerConstraints caps each line at 200 characters and refuses a bad address", (t) => {
  const cfg = setup(t);
  recordRunnerConstraints(cfg, `claude#${LABEL}`, { operator: [`do not ${"z".repeat(300)}`] });
  const line = readPad(cfg, `claude#${LABEL}`).constraints;
  assert.ok(line.length <= 200 && line.endsWith("…"));
  assert.throws(() => recordRunnerConstraints(cfg, "claude#nothex", { brief: ["never"] }), /invalid session address/);
});

// The MCP surface: the tool adds the caller's lines as (agent) lines beside the runner's.
function mcp(t) {
  const { stateDir } = setup(t);
  const env = {
    PATH: process.env.PATH, HOME: os.tmpdir(), AI_COLLAB_URL: "http://127.0.0.1:9", AI_COLLAB_PROJECT: "demo",
    AI_COLLAB_PEER: "claude", AI_COLLAB_STATE_DIR: stateDir,
  };
  return { stateDir, client: toolClient({ env, cwd: os.tmpdir(), host: "" }) };
}

test("session_pad merges constraints through the MCP surface", async (t) => {
  const { stateDir, client } = mcp(t);
  const cfg = { stateDir, project: "demo", peer: "claude" };
  recordRunnerConstraints(cfg, `claude#${LABEL}`, { brief: ["never push main"] });
  const written = await client.callTool("session_pad", { session: LABEL, constraints: "keep the suite green" });
  assert.equal(written.pad.constraints, "(brief) never push main\n(agent) keep the suite green");
  const read = (await client.callTool("session_pad", { session: LABEL })).pad;
  assert.equal(read.constraints, "(brief) never push main\n(agent) keep the suite green");
  assert.ok(Object.keys(read).includes("constraints"), "the read view carries the new section");
});
