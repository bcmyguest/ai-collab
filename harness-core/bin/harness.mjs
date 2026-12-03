#!/usr/bin/env node
/**
 * harness stage <name>            print the resolved stage text
 * harness stage --command "<cmd>" resolve the stage a command triggers, then print it
 * Exit 0 printed a stage; exit 1 no stage matched. See harness-core/README.md for the contract.
 */
import { resolveStage, stageForCommand } from "../stage.mjs";

const [sub, ...rest] = process.argv.slice(2);
const ci = rest.indexOf("--command");
const stage = sub === "stage" ? (ci >= 0 ? stageForCommand(rest[ci + 1] || "") : rest[0] || "") : "";
const found = stage ? resolveStage(stage, { cwd: process.cwd(), env: process.env }) : null;
if (!found) {
  process.stderr.write(`harness: no stage for ${JSON.stringify(stage || (ci >= 0 ? `--command ${rest[ci + 1]}` : "usage: harness stage <name>|--command \"<cmd>\""))}\n`);
  process.exit(1);
}
process.stdout.write(found.text.endsWith("\n") ? found.text : `${found.text}\n`);
