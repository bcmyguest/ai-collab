// The runner-only pad writer (roadmap stage 3, piece 3): it records changes and verification, merges and dedupes lines,
// keeps the newest lines under the cap, and the agent's session_pad still refuses both sections.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { padFile, padText, readPad, recordRunnerSections, updatePad, PAD_SECTION_MAX } from "../lib/pad.ts";
import { tempDir } from "./helpers/tmp.mjs";

const LABEL = "aabbccddeeff0123";
const ADDRESS = `claude#${LABEL}`;
const setup = (t) => ({ stateDir: tempDir(t, "ai-collab-pad-runner-"), project: "demo", peer: "claude", session: LABEL });

test("recordRunnerSections writes the runner sections and keeps the agent's", (t) => {
  const cfg = setup(t);
  updatePad(cfg, { label: LABEL, sections: { objective: "ship piece 3" } });
  const pad = recordRunnerSections(cfg, ADDRESS, { changes: ["Edited lib/pad.ts", "Committed: feat: pad writer"], verification: ["npm test: 12 passed, 0 failed"] });
  assert.equal(pad.objective, "ship piece 3", "the agent's sections survive");
  assert.equal(pad.changes, "Edited lib/pad.ts\nCommitted: feat: pad writer");
  assert.equal(pad.verification, "npm test: 12 passed, 0 failed");
  const read = readPad(cfg, ADDRESS);
  assert.equal(read.changes, pad.changes, "the file holds what the writer returned");
  const text = padText(read);
  assert.match(text, /## Changes\nEdited lib\/pad\.ts\nCommitted: feat: pad writer/);
  assert.match(text, /## Verification\nnpm test: 12 passed, 0 failed/);
});

test("a second flush dedupes change lines and replaces the line of a repeated command", (t) => {
  const cfg = setup(t);
  recordRunnerSections(cfg, ADDRESS, { changes: ["Edited a.ts", "Edited b.ts"], verification: ["npm test: 1 passed, 3 failed"] });
  const pad = recordRunnerSections(cfg, ADDRESS, { changes: ["Edited b.ts", "Edited c.ts"], verification: ["npm test: 4 passed, 0 failed"] });
  assert.equal(pad.changes, "Edited a.ts\nEdited b.ts\nEdited c.ts", "a repeated change is not written twice");
  assert.equal(pad.verification, "npm test: 4 passed, 0 failed", "only the latest result per command is kept");
});

test("over the cap the newest lines survive", (t) => {
  const cfg = setup(t);
  const lines = Array.from({ length: 200 }, (_, i) => `Edited file-${String(i).padStart(3, "0")}.ts`);
  assert.ok(lines.join("\n").length > PAD_SECTION_MAX, "the sample is over the cap");
  const pad = recordRunnerSections(cfg, ADDRESS, { changes: lines });
  assert.ok(pad.changes.length <= PAD_SECTION_MAX, `kept ${pad.changes.length} characters`);
  const kept = pad.changes.split("\n");
  assert.equal(kept.at(-1), "Edited file-199.ts", "the newest line is kept");
  assert.ok(!pad.changes.includes("file-000"), "the oldest line went first");
  assert.ok(pad.changes.includes(kept[0]), "what is kept is a contiguous newest tail");
});

test("nothing to record writes no pad", (t) => {
  const cfg = setup(t);
  assert.equal(recordRunnerSections(cfg, ADDRESS, { changes: [], verification: [] }), null);
  assert.ok(!existsSync(padFile(cfg, ADDRESS)));
  assert.throws(() => recordRunnerSections(cfg, "claude#nothex", { changes: ["x"] }), /invalid session address/);
});

test("the agent tool still refuses both runner sections after the runner wrote them", (t) => {
  const cfg = setup(t);
  recordRunnerSections(cfg, ADDRESS, { changes: ["Edited a.ts"], verification: ["npm test: passed"] });
  assert.throws(() => updatePad(cfg, { label: LABEL, sections: { changes: "my own changes" } }), /written by the runner/);
  assert.throws(() => updatePad(cfg, { label: LABEL, sections: { verification: "I checked myself" } }), /written by the runner/);
  assert.equal(readPad(cfg, ADDRESS).changes, "Edited a.ts", "the refusal left the runner's lines alone");
});
