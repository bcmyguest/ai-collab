import test, { after as afterAll } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { priceTurn } from "../lib/analyze-run-code.ts";
import { tempDir } from "./helpers/tmp.mjs";
import { addSample, tokensFromClaude, tokensFromCodex, turnRecords, sumUsage, appendTurnUsage, readTurnUsage } from "../lib/turn-usage.ts";

const MODEL = "claude-haiku-5-5";
const tok = (input, output, cacheRead = 0, cw5 = 0) => ({ input, cw5, cw1: 0, cacheRead, output });
const turn = (run, t, { node = "build", pr = null, model = MODEL } = {}) => {
  const acc = new Map();
  addSample(acc, { key: "msg", role: "main", model, tok: t });
  return turnRecords(acc, { harness: "claude", model, ts: 1, run, node, pr });
};

test("tokensFromClaude splits cache writes by TTL", () => {
  assert.deepEqual(tokensFromClaude({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 10 } }), { input: 10, cw5: 20, cw1: 10, cacheRead: 100, output: 5 });
});

test("tokensFromClaude puts an unsplit cache write in the 5-minute bucket", () => {
  assert.deepEqual(tokensFromClaude({ input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 7 }), { input: 1, cw5: 7, cw1: 0, cacheRead: 0, output: 2 });
});

test("tokensFromCodex takes cached input out of input", () => {
  assert.deepEqual(tokensFromCodex({ inputTokens: 1000, cachedInputTokens: 400, outputTokens: 50 }), { input: 600, cw5: 0, cw1: 0, cacheRead: 400, output: 50 });
});

test("turnRecords: one record per role, a repeated message counted once", () => {
  const acc = new Map();
  addSample(acc, { key: "m1", role: "main", model: MODEL, tok: tok(10, 5) });
  addSample(acc, { key: "m1", role: "main", model: MODEL, tok: tok(10, 9) });
  addSample(acc, { key: "m2", role: "main", model: MODEL, tok: tok(20, 1) });
  addSample(acc, { key: "s1", role: "subagent", model: MODEL, tok: tok(3, 2) });
  const recs = turnRecords(acc, { harness: "claude", model: MODEL, ts: 1, run: "r1", node: "build", pr: null });
  assert.equal(recs.length, 2);
  const main = recs.find((r) => r.role === "main");
  const sub = recs.find((r) => r.role === "subagent");
  assert.deepEqual(main.usage, { prefix: 0, accumulated: 30, cacheRead: 0, output: 10 });
  assert.deepEqual(sub.usage, { prefix: 0, accumulated: 3, cacheRead: 0, output: 2 });
  assert.equal(main.run, "r1");
  assert.equal(main.node, "build");
});

test("sumUsage sums tokens and list-price cost per run and per PR", () => {
  const t1 = tok(100, 10, 1000), t2 = tok(50, 5), t3 = tok(7, 3, 0, 40);
  const recs = [...turn("r1", t1, { pr: 184 }), ...turn("r1", t2, { pr: 184 }), ...turn("r2", t3, { node: "review" })];
  const sums = sumUsage(recs);
  const usd = (t) => priceTurn("claude", MODEL, t);
  const r1 = sums.byRun.get("r1");
  assert.equal(r1.turns, 2);
  assert.equal(r1.output, 15);
  assert.equal(r1.accumulated, 150);
  assert.equal(r1.cacheRead, 1000);
  assert.ok(Math.abs(r1.usd - (usd(t1) + usd(t2))) < 1e-12);
  assert.ok(Math.abs(sums.byRun.get("r2").usd - usd(t3)) < 1e-12);
  assert.equal(sums.byPr.get(184).turns, 2);
  assert.equal(sums.byPr.has(null), false);
});

test("a turn with no usage report records null and stays out of the sums", () => {
  const cursor = turnRecords(new Map(), { harness: "cursor", model: "composer", ts: 1, run: "r3", node: "build", pr: null });
  assert.equal(cursor.length, 1);
  assert.equal(cursor[0].usage, null);
  assert.equal(cursor[0].usd, null);
  const mixed = sumUsage([...cursor, ...turn("r3", tok(1, 1))]).byRun.get("r3");
  assert.equal(mixed.turns, 2);
  assert.equal(mixed.withUsage, 1);
  assert.equal(mixed.output, 1);
  const only = sumUsage(cursor).byRun.get("r3");
  assert.equal(only.withUsage, 0);
  assert.equal(only.output, 0);
  assert.equal(only.usd, null);
});

test("records outside a run are not summed per run", () => {
  const recs = turnRecords(new Map(), { harness: "codex", model: null, ts: 1, run: null, node: null, pr: null });
  assert.equal(sumUsage(recs).byRun.size, 0);
});

test("records append to a JSONL file and read back", () => {
  const dir = tempDir({ after: afterAll }, "turn-usage-");
  const file = join(dir, "turn-usage.jsonl");
  assert.deepEqual(readTurnUsage(file), []);
  appendTurnUsage(file, turn("r1", tok(1, 2)));
  appendTurnUsage(file, turnRecords(new Map(), { harness: "codex", model: null, ts: 2, run: null, node: null, pr: null }));
  const back = readTurnUsage(file);
  assert.equal(back.length, 2);
  assert.equal(back[0].run, "r1");
  assert.equal(back[1].usage, null);
});
