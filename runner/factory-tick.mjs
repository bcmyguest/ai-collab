#!/usr/bin/env node
// Scheduled factory tick: node runner/factory-tick.mjs, run from the project root (schedules.json cwd).
import { loadConfig } from "../lib/config.ts";
import { factoryTick } from "../lib/factory-tick.ts";
import { runnerClient } from "./client.ts";

const cfg = loadConfig(process.env, { cwd: process.cwd(), host: "operator" });
if (!cfg.enabled) throw Error(`AI Collab project registration is unavailable: ${cfg.reason ?? process.cwd()}`);
for (const line of await factoryTick({ cfg, root: process.cwd(), runner: runnerClient({ timeoutMs: 300_000 }) })) console.log(line);
