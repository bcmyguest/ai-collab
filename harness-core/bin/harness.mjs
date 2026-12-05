#!/usr/bin/env node
/**
 * harness stage <name>            print the resolved stage text
 * harness stage --command "<cmd>" resolve the stage a command triggers, then print it
 * harness verify [--body-file <f> | --pr <n>]   run the prek manual stage, record output and HEAD sha
 * harness verify --check (--event <f> | --body-file <f> --sha <sha> | --pr <n>)   fail unless the record is a pass at the head
 * See harness-core/README.md for the contract and exit codes.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { resolveStage, stageForCommand } from "../stage.mjs";
import { checkRecord, formatRecord, runVerify, upsertRecord } from "../verify.mjs";

const [sub, ...rest] = process.argv.slice(2);

function flag(name) {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] || "" : undefined;
}

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function gh(args, input) {
  const r = spawnSync("gh", args, { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] });
  if (r.status !== 0) fail(`harness verify: gh ${args.join(" ")} failed: ${(r.stderr || r.error?.message || "").trim()}`, 2);
  return r.stdout;
}

function stage() {
  const ci = rest.indexOf("--command");
  const name = ci >= 0 ? stageForCommand(rest[ci + 1] || "") : rest[0] || "";
  const found = name ? resolveStage(name, { cwd: process.cwd(), env: process.env }) : null;
  if (!found) fail(`harness: no stage for ${JSON.stringify(name || (ci >= 0 ? `--command ${rest[ci + 1]}` : "usage: harness stage <name>|--command \"<cmd>\""))}`);
  process.stdout.write(found.text.endsWith("\n") ? found.text : `${found.text}\n`);
}

function check() {
  const event = flag("--event");
  const bodyFile = flag("--body-file");
  const pr = flag("--pr");
  let body;
  let sha;
  if (event) {
    const pull = JSON.parse(fs.readFileSync(event, "utf8")).pull_request;
    if (!pull) fail("harness verify --check: the event is not a pull_request event", 2);
    body = pull.body || "";
    sha = pull.head?.sha || "";
  } else if (bodyFile) {
    body = fs.readFileSync(bodyFile, "utf8");
    sha = flag("--sha") || "";
  } else if (pr) {
    const view = JSON.parse(gh(["pr", "view", pr, "--json", "body,headRefOid"]));
    body = view.body || "";
    sha = view.headRefOid || "";
  } else {
    fail("usage: harness verify --check (--event <file> | --body-file <file> --sha <sha> | --pr <number>)", 2);
  }
  const result = checkRecord(body, sha);
  if (!result.ok) fail(`harness verify: ${result.reason}`);
  process.stdout.write(`harness verify: ${result.reason}\n`);
}

function verify() {
  const bodyFile = flag("--body-file");
  const pr = flag("--pr");
  const result = runVerify({ cwd: process.cwd(), env: process.env });
  if (result.error) fail(result.error, 2);
  const block = formatRecord(result);
  if (bodyFile) {
    const old = fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile, "utf8") : "";
    fs.writeFileSync(bodyFile, upsertRecord(old, block));
  } else if (pr) {
    const view = JSON.parse(gh(["pr", "view", pr, "--json", "body"]));
    gh(["pr", "edit", pr, "--body-file", "-"], upsertRecord(view.body || "", block));
  }
  process.stdout.write(`${block}\n`);
  process.exit(result.exitCode === 0 ? 0 : result.exitCode || 1);
}

if (sub === "stage") stage();
else if (sub === "verify") (rest.includes("--check") ? check : verify)();
else fail(`usage: harness stage <name>|--command "<cmd>"; harness verify [--check]`);
