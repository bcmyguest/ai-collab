/**
 * Token use per harness turn, recorded by the runner: one record per turn and role, stamped with the pattern run and
 * node (null outside a run) and the PR when one is known. Tokens come from the harness's usage reports; cost is the list
 * price from priceTurn. A turn with no usage report (cursor) records usage null and is left out of the sums, not
 * counted as zero. usage.prefix is the cached input (reads and writes), usage.accumulated the fresh input, and
 * usage.cacheRead the reads inside prefix.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { priceTurn } from "./analyze-run-code.ts";
import type { TokenCounts } from "./analyze-sources.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- usage objects are harness JSON checked field by field
type Json = any;

export type UsageRole = "main" | "subagent" | "compaction" | "title";

/** One usage report from a harness; key names the message (or response) it belongs to. */
export interface UsageSample { key: string; role: UsageRole; model: string | null; tok: TokenCounts }

export interface TurnUsage {
  ts: number;
  harness: string;
  model: string | null;
  role: UsageRole;
  run: string | null;
  node: string | null;
  pr: number | null;
  usage: { prefix: number; accumulated: number; cacheRead: number; output: number } | null;
  usd: number | null;
}

export interface UsageSums { byRun: Map<string, Totals>; byPr: Map<number, Totals> }

export interface Totals {
  turns: number;
  withUsage: number;
  unpriced: number;
  prefix: number;
  accumulated: number;
  cacheRead: number;
  output: number;
  usd: number | null;
}

export interface TurnStamp { harness: string; model: string | null; ts: number; run: string | null; node: string | null; pr: number | null }

const count = (value: unknown): number => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0);

/** Claude Code assistant message usage. A write with no TTL split counts as 5-minute. */
export function tokensFromClaude(usage: Json): TokenCounts {
  const split = usage?.cache_creation ?? {};
  const c5 = count(split.ephemeral_5m_input_tokens);
  const c1 = count(split.ephemeral_1h_input_tokens);
  const total = count(usage?.cache_creation_input_tokens);
  return {
    input: count(usage?.input_tokens),
    cw5: c5 || (c1 ? 0 : total),
    cw1: c1,
    cacheRead: count(usage?.cache_read_input_tokens),
    output: count(usage?.output_tokens),
  };
}

/** Codex token breakdown: inputTokens includes the cached part, which is split out. */
export function tokensFromCodex(breakdown: Json): TokenCounts {
  const input = count(breakdown?.inputTokens);
  const cached = Math.min(count(breakdown?.cachedInputTokens), input);
  return { input: input - cached, cw5: 0, cw1: 0, cacheRead: cached, output: count(breakdown?.outputTokens) };
}

/** Adds a sample to a turn's accumulator; a repeated key keeps the sample with the larger output count. */
export function addSample(acc: Map<string, UsageSample>, sample: UsageSample): void {
  const seen = acc.get(sample.key);
  if (!seen || sample.tok.output >= seen.tok.output) acc.set(sample.key, sample);
}

/** One record per role of a turn, priced at list price. An empty accumulator is a turn with no usage report. */
export function turnRecords(acc: Iterable<UsageSample> | Map<string, UsageSample>, stamp: TurnStamp): TurnUsage[] {
  const byRole = new Map<UsageRole, { tok: TokenCounts; model: string | null }>();
  for (const sample of acc instanceof Map ? acc.values() : acc) {
    const cur = byRole.get(sample.role) ?? { tok: { input: 0, cw5: 0, cw1: 0, cacheRead: 0, output: 0 }, model: null };
    for (const k of ["input", "cw5", "cw1", "cacheRead", "output"] as const) cur.tok[k] += sample.tok[k];
    cur.model ??= sample.model;
    byRole.set(sample.role, cur);
  }
  const make = (role: UsageRole, tok: TokenCounts | null, model: string | null): TurnUsage => {
    const name = model ?? stamp.model;
    return {
      ts: stamp.ts, harness: stamp.harness, model: name, role, run: stamp.run, node: stamp.node, pr: stamp.pr,
      usage: tok && { prefix: tok.cw5 + tok.cw1 + tok.cacheRead, accumulated: tok.input, cacheRead: tok.cacheRead, output: tok.output },
      usd: tok && name ? priceTurn(stamp.harness, name, tok) : null,
    };
  };
  if (!byRole.size) return [make("main", null, null)];
  return [...byRole].map(([role, { tok, model }]) => make(role, tok, model));
}

const zero = (): Totals => ({ turns: 0, withUsage: 0, unpriced: 0, prefix: 0, accumulated: 0, cacheRead: 0, output: 0, usd: null });

/** Totals per pattern run and per PR; records with no run (or no PR) are left out of that grouping. */
export function sumUsage(records: TurnUsage[]): UsageSums {
  const byRun = new Map<string, Totals>();
  const byPr = new Map<number, Totals>();
  const add = <K>(map: Map<K, Totals>, key: K | null, r: TurnUsage): void => {
    if (key === null || key === undefined) return;
    const t = map.get(key) ?? zero();
    map.set(key, t);
    t.turns += 1;
    if (r.usage) {
      t.withUsage += 1;
      t.prefix += r.usage.prefix;
      t.accumulated += r.usage.accumulated;
      t.cacheRead += r.usage.cacheRead;
      t.output += r.usage.output;
      if (r.usd === null) t.unpriced += 1;
      else t.usd = (t.usd ?? 0) + r.usd;
    }
  };
  for (const r of records) {
    add(byRun, r.run, r);
    add(byPr, r.pr, r);
  }
  return { byRun, byPr };
}

export function appendTurnUsage(file: string, records: TurnUsage[]): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, records.map((r) => JSON.stringify(r) + "\n").join(""));
}

/** Records in the file, oldest first; a missing file is empty and a damaged line is skipped. */
export function readTurnUsage(file: string): TurnUsage[] {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { return []; }
  const out: TurnUsage[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { out.push(JSON.parse(line) as TurnUsage); } catch { /* damaged line */ }
  }
  return out;
}
