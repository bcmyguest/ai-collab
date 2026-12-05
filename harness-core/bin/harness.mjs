#!/usr/bin/env node
/**
 * harness stage <name>            print the resolved stage text
 * harness stage --command "<cmd>" resolve the stage a command triggers, then print it
 * harness verify [--body-file <f> | --pr <n>]   run the prek manual stage, record output and HEAD sha
 * harness verify --check (--event <f> | --body-file <f> --sha <sha> | --pr <n>)   fail unless the record is a pass at the head
 * harness ci <pr> [--once] [--json] [--interval <s>] [--timeout <s>]   wait for CI, rerun a flake once, exit 10 on a real failure
 * harness risk <pr> [--json]   print the risk floor and the rules that set it (.harness/risk.yaml)
 * harness review <pr> --level <low|medium|high> --reason <text> --author <model> --reviewer <model> [--dry-run]
 *                                post the verdict as a PR comment and the harness/review status
 * harness gate <pr> [--json]     exit 0 low/medium may merge, 10 high waits for the operator, 20 not ready
 * See harness-core/README.md for the contract and exit codes.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EXIT, formatTick, tick } from "../ci.mjs";
import { resolveStage, stageForCommand } from "../stage.mjs";
import { checkRecord, formatRecord, runVerify, upsertRecord } from "../verify.mjs";
import { checkReviewer, checkVerdict, decide, floor, gatherFacts, LEVELS, loadRules, reviewStatus, RISK_FILE } from "../risk.mjs";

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

function ghRaw(args, input) {
  const r = spawnSync("gh", args, { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  return { status: r.status ?? 127, stdout: r.stdout || "", stderr: r.stderr || r.error?.message || "" };
}

function prNumber(usage) {
  const pr = rest[0];
  if (!pr || !/^\d+$/.test(pr)) fail(usage, 2);
  return pr;
}

function rulesFile() {
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = top.status === 0 ? top.stdout.trim() : process.cwd();
  const file = path.join(root, RISK_FILE);
  if (!fs.existsSync(file)) fail(`harness risk: no ${RISK_FILE} at ${root}`, 2);
  return loadRules(fs.readFileSync(file, "utf8"));
}

function facts(pr) {
  try {
    return gatherFacts({ pr, gh: ghRaw });
  } catch (e) {
    return fail(`harness: ${e.message}`, 2);
  }
}

function risk() {
  const pr = prNumber("usage: harness risk <pr-number> [--json]");
  const f = facts(pr);
  const result = floor(f, rulesFile());
  if (rest.includes("--json")) return process.stdout.write(`${JSON.stringify({ pr, sha: f.sha, ciState: f.ciState, verifyOk: f.verifyOk, ...result })}\n`);
  process.stdout.write(`risk ${result.level} (PR ${pr} at ${f.sha.slice(0, 12)})\n`);
  for (const r of result.rules) process.stdout.write(`- ${r.rule}: ${r.detail}\n`);
}

function repoName() {
  const r = ghRaw(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
  if (r.status !== 0) fail(`harness: gh repo view failed: ${(r.stderr || r.stdout).trim()}`, 2);
  return r.stdout.trim();
}

function review() {
  const usage = "usage: harness review <pr-number> --level <low|medium|high> --reason <text> --author <model> --reviewer <model> [--dry-run]";
  const pr = prNumber(usage);
  const level = flag("--level") || "";
  const reason = flag("--reason") || "";
  const same = checkReviewer({ author: flag("--author"), reviewer: flag("--reviewer") });
  if (!same.ok) fail(`harness review: ${same.reason}`, 2);
  if (!LEVELS.includes(level)) fail(usage, 2);
  const f = facts(pr);
  const result = floor(f, rulesFile());
  const verdict = checkVerdict({ floor: result.level, verdict: level, reason });
  if (!verdict.ok) fail(`harness review: ${verdict.reason}`);
  const status = reviewStatus(verdict.level);
  const body = [
    "### Harness review",
    "",
    `- risk: ${verdict.level} (floor ${result.level})`,
    `- reviewer: ${flag("--reviewer")} (author ${flag("--author")})`,
    `- head: \`${f.sha}\``,
    `- reason: ${verdict.reason || "none: at the floor"}`,
    ...result.rules.map((r) => `- floor rule ${r.rule}: ${r.detail}`),
    "",
    `status harness/review: ${status.state}, ${status.description}`,
  ].join("\n");
  if (rest.includes("--dry-run")) return process.stdout.write(`${body}\n`);
  const c = ghRaw(["pr", "comment", pr, "--body-file", "-"], body);
  if (c.status !== 0) fail(`harness review: gh pr comment failed: ${(c.stderr || c.stdout).trim()}`, 2);
  const s = ghRaw(["api", "-X", "POST", `repos/${repoName()}/statuses/${f.sha}`, "-f", `state=${status.state}`, "-f", "context=harness/review", "-f", `description=${status.description}`]);
  if (s.status !== 0) fail(`harness review: gh api status failed: ${(s.stderr || s.stdout).trim()}`, 2);
  process.stdout.write(`harness review: ${verdict.level} posted on PR ${pr} at ${f.sha.slice(0, 12)}\n`);
}

function gate() {
  const pr = prNumber("usage: harness gate <pr-number> [--json]");
  const f = facts(pr);
  const reviewed = reviewedLevel(f.sha);
  const floorLevel = floor(f, rulesFile()).level;
  const level = reviewed && LEVELS.indexOf(reviewed) >= LEVELS.indexOf(floorLevel) ? reviewed : null;
  const d = level ? decide({ level, ciState: f.ciState, verifyOk: f.verifyOk }) : { action: "wait", reason: reviewed ? "the review is below the floor" : "no harness/review status at the head" };
  const code = { merge: 0, operator: 10, wait: 20 }[d.action];
  const out = { pr, sha: f.sha, level, action: d.action, reason: d.reason };
  if (rest.includes("--json")) process.stdout.write(`${JSON.stringify(out)}\n`);
  else process.stdout.write(`${d.action}: ${d.reason}\n`);
  process.exit(code);
}

/** The level of the newest harness/review status at sha that is success or pending, or null. Its description starts "risk <level>:". */
function reviewedLevel(sha) {
  const r = ghRaw(["api", `repos/${repoName()}/commits/${sha}/statuses`]);
  if (r.status !== 0) fail(`harness gate: gh api statuses failed: ${(r.stderr || r.stdout).trim()}`, 2);
  // A status that failed or errored is not a review; only success (approved) or pending (high) counts.
  const latest = JSON.parse(r.stdout).find((s) => s.context === "harness/review" && ["success", "pending"].includes(s.state));
  const m = latest?.description?.match(/^risk (low|medium|high):/);
  return m ? m[1] : null;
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

async function ci() {
  const pr = rest[0];
  const usage = "usage: harness ci <pr-number> [--once] [--json] [--interval <seconds>] [--timeout <seconds>]";
  if (!pr || !/^\d+$/.test(pr)) fail(usage, 2);
  const interval = Number(flag("--interval") ?? 30);
  const timeout = Number(flag("--timeout") ?? 3600);
  if (!Number.isFinite(interval) || interval < 0 || !Number.isFinite(timeout) || timeout < 0) fail(usage, 2);
  const once = rest.includes("--once");
  const json = rest.includes("--json");
  const deadline = Date.now() + timeout * 1000;
  for (;;) {
    const r = tick({ pr });
    const done = once || r.exitCode !== EXIT.waiting || Date.now() >= deadline;
    if (done || !json) process.stdout.write(`${json ? JSON.stringify(r) : formatTick(r)}\n`);
    if (done) process.exit(r.exitCode);
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
  }
}

if (sub === "stage") stage();
else if (sub === "verify") (rest.includes("--check") ? check : verify)();
else if (sub === "ci") await ci();
else if (sub === "risk") risk();
else if (sub === "review") review();
else if (sub === "gate") gate();
else fail(`usage: harness stage <name>|--command "<cmd>"; harness verify [--check]; harness ci <pr>; harness risk <pr>; harness review <pr>; harness gate <pr>`);
