#!/usr/bin/env node
/**
 * harness stage <name>            print the resolved stage text
 * harness stage --command "<cmd>" resolve the stage a command triggers, then print it
 * harness verify [--check] [--pr <n>] [--json]   record or check the verify block (step 2)
 * Exit 0 printed a stage or passed; exit 1 no stage matched or check failed. See harness-core/README.md for the contract.
 */
import { resolveStage, stageForCommand } from "../stage.mjs";
import { verifyCommand } from "../verify.mjs";

const [sub, ...rest] = process.argv.slice(2);

if (sub === "verify") {
  process.exitCode = await verifyCommand(rest, { cwd: process.cwd(), env: process.env });
} else {
  const ci = rest.indexOf("--command");
  const stage = sub === "stage" ? (ci >= 0 ? stageForCommand(rest[ci + 1] || "") : rest[0] || "") : "";
  const found = stage ? resolveStage(stage, { cwd: process.cwd(), env: process.env }) : null;
  if (!found) {
    process.stderr.write(`harness: no stage for ${JSON.stringify(stage || (ci >= 0 ? `--command ${rest[ci + 1]}` : "usage: harness stage <name>|--command \"<cmd>\""))}\n`);
    process.exit(1);
  }
  process.stdout.write(found.text.endsWith("\n") ? found.text : `${found.text}\n`);
}
