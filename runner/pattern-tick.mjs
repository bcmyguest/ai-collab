#!/usr/bin/env node
// Scheduled pattern tick: node runner/pattern-tick.mjs <pattern> <task> [--check]. Run from the project root (schedules.json cwd).
import { loadConfig } from "../lib/config.ts";
import { patternTick } from "../lib/pattern-tick.ts";
import { runnerClient } from "./client.ts";

const args = process.argv.slice(2);
const check = args.includes("--check");
const [pattern, task] = args.filter((arg) => arg !== "--check");
if (!pattern || !task) {
  console.error("usage: pattern-tick.mjs <pattern> <task> [--check]");
  process.exit(2);
}
const cfg = loadConfig(process.env, { cwd: process.cwd(), host: "operator" });
if (!cfg.enabled) throw Error(`AI Collab project registration is unavailable: ${cfg.reason ?? process.cwd()}`);
console.log(await patternTick({ cfg, pattern, task, check, runner: runnerClient({ timeoutMs: 300_000 }) }));
