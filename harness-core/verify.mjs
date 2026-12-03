/**
 * Harness² v2 recorded verify (docs/harness2-v2.md step 2, docs/adr/0001).
 * `harness verify` runs the prek manual stage and records the HEAD sha and exit in the PR body;
 * `harness verify --check` fails unless that record matches the PR head and exit 0.
 * Plain node ESM; the forge and the command runner are injected, so tests need no network.
 */
import { createForge, originUrl, runCommand } from "./forge.mjs";

export const VERIFY_COMMAND = "prek run --stage manual --all-files";
export const TAIL_LINES = 40;
const BLOCK_RE = /<!-- harness:verify [\s\S]*?-->[\s\S]*?<!-- \/harness:verify -->/;
const OPEN_RE = /^<!-- harness:verify sha=([0-9a-f]{40}) exit=(\d+) -->/;

/** The last TAIL_LINES lines of command output. */
export function tailLines(output) {
  return output.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n").slice(-TAIL_LINES);
}

/** The verify block for a run; the fence grows past any backtick run in the output. */
export function renderBlock({ sha, exit, command = VERIFY_COMMAND, tail }) {
  const longest = Math.max(2, ...(tail.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return [
    `<!-- harness:verify sha=${sha} exit=${exit} -->`,
    `\`${command}\``,
    `${fence}text`,
    tail,
    fence,
    "<!-- /harness:verify -->",
  ].join("\n");
}

/** Body with the block replacing an existing one, or appended after the rest of the body. */
export function upsertBlock(body, block) {
  // A function replacement keeps `$&`-style sequences in the output literal.
  if (BLOCK_RE.test(body)) return body.replace(BLOCK_RE, () => block);
  return body.trim() ? `${body.trimEnd()}\n\n${block}\n` : `${block}\n`;
}

/** The last lines that fit in budget characters; cuts the newest line's start when one line alone is too long. */
export function fitTail(lines, budget) {
  if (budget <= 0) return "";
  let kept = lines;
  while (kept.length > 1 && kept.join("\n").length > budget) kept = kept.slice(1);
  return kept.join("\n").slice(-budget);
}

/**
 * The body with the block for this run, trimmed so the body stays within limit characters.
 * Each pass shrinks the tail by the overshoot, so the loop ends.
 */
export function recordBlock({ body, sha, exit, command = VERIFY_COMMAND, output, limit = Infinity }) {
  const lines = tailLines(output);
  const render = (tail) => renderBlock({ sha, exit, command, tail });
  let tail = lines.join("\n");
  let block = render(tail);
  let text = upsertBlock(body, block);
  while (text.length > limit) {
    const budget = tail.length - (text.length - limit);
    tail = budget > 0 ? fitTail(lines, budget) : "";
    block = render(tail);
    text = upsertBlock(body, block);
    if (!tail) break;
  }
  return { body: text, block, tail };
}

/** The sha, exit and command of the verify block in a PR body, or null when there is no valid block. */
export function readBlock(body) {
  const match = BLOCK_RE.exec(body ?? "");
  const open = match && OPEN_RE.exec(match[0]);
  if (!open) return null;
  const command = match[0].split("\n")[1]?.replace(/^`|`$/g, "") ?? null;
  return { sha: open[1], exit: Number(open[2]), command };
}

/** The check verdict: code 0 pass, 1 fail, with one line saying which. */
export function checkBlock({ body, head }) {
  const block = readBlock(body);
  const base = { sha: block?.sha ?? null, exit: block?.exit ?? null, command: block?.command ?? null, head };
  if (!block) return { ...base, code: 1, result: "fail", reason: "verify block missing from the PR body" };
  if (block.sha !== head) {
    const reason = `verify block sha ${block.sha.slice(0, 7)} differs from head ${head.slice(0, 7)}`;
    return { ...base, code: 1, result: "fail", reason };
  }
  if (block.exit !== 0) return { ...base, code: 1, result: "fail", reason: `verify exit ${block.exit}` };
  return { ...base, code: 0, result: "pass", reason: `verified sha ${block.sha.slice(0, 7)} exit 0` };
}

/** Parses the arguments after `harness verify`; throws on an unknown flag or a bad --pr. */
export function parseVerifyArgs(argv) {
  const opts = { check: false, json: false, pr: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") opts.check = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--pr") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error("--pr takes a PR number");
      opts.pr = n;
    } else throw new Error(`unknown argument ${arg}; usage: harness verify [--check] [--pr <n>] [--json]`);
  }
  return opts;
}

function gitOut(run, cwd, args) {
  const r = run("git", args, { cwd });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${firstLine(r.stderr) || `exit ${r.status}`}`);
  return r.stdout.trim();
}

function firstLine(text) {
  return String(text).trim().split("\n")[0] ?? "";
}

function currentBranch(run, cwd) {
  return run("git", ["branch", "--show-current"], { cwd }).stdout.trim() || null;
}

function resolveForge(io) {
  if (io.forge !== undefined) return io.forge;
  return createForge({ url: originUrl({ cwd: io.cwd, run: io.run }), cwd: io.cwd, env: io.env, run: io.run, fetch: io.fetch });
}

async function recordRun(opts, io) {
  const sha = gitOut(io.run, io.cwd, ["rev-parse", "HEAD"]);
  const prek = io.run("prek", ["run", "--stage", "manual", "--all-files"], {
    cwd: io.cwd,
    env: { ...io.env, PREK_COLOR: "never" },
  });
  const exit = prek.status ?? 2;
  const output = prek.stdout + prek.stderr;
  let found = null;
  let fit = recordBlock({ body: "", sha, exit, output });
  let note = "block not recorded";
  let forgeFailed = null;
  try {
    const forge = resolveForge(io);
    if (!forge) note = "origin is not GitHub or Azure DevOps; block not recorded";
    else {
      found = await forge.find({ pr: opts.pr, branch: currentBranch(io.run, io.cwd) });
      if (!found) note = opts.pr ? `PR #${opts.pr} not found; block not recorded` : "no open PR for this branch; block not recorded";
      else {
        fit = recordBlock({ body: found.body, sha, exit, output, limit: forge.bodyLimit });
        await forge.write({ number: found.number, body: fit.body });
        note = `recorded on PR #${found.number}`;
      }
    }
  } catch (error) {
    forgeFailed = error.message;
  }
  if (opts.json) io.stdout(`${JSON.stringify({ sha, exit, command: VERIFY_COMMAND, pr: found?.number ?? null })}\n`);
  else {
    io.stdout(`${fit.block}\n`);
    io.stdout(`${note}\n`);
  }
  if (forgeFailed) {
    io.stderr(`harness: ${forgeFailed}\n`);
    return 2;
  }
  return exit;
}

async function checkRun(opts, io) {
  let verdict;
  try {
    const forge = resolveForge(io);
    if (!forge) throw new Error("origin is not GitHub or Azure DevOps");
    const found = await forge.find({ pr: opts.pr, branch: currentBranch(io.run, io.cwd) });
    if (!found) throw new Error(opts.pr ? `PR #${opts.pr} not found` : "no open PR for this branch");
    if (!found.head) throw new Error(`PR #${found.number} has no head sha`);
    verdict = { ...checkBlock({ body: found.body, head: found.head }), pr: found.number };
  } catch (error) {
    io.stderr(`harness: ${error.message}\n`);
    return 2;
  }
  if (opts.json) io.stdout(`${JSON.stringify(verdict)}\n`);
  else io.stdout(`${verdict.result}: ${verdict.reason}\n`);
  return verdict.code;
}

/**
 * Runs `harness verify` (or `--check`) with argv after the subcommand; returns the exit code.
 * io: {cwd, env, stdout, stderr, run, fetch, forge}. forge: undefined resolves from origin.
 * Exit 2 covers a check that could not run, and a verify whose prek ran but the PR could not be written.
 */
export async function verifyCommand(argv, io) {
  const full = {
    cwd: io.cwd,
    env: io.env ?? process.env,
    stdout: io.stdout ?? ((s) => process.stdout.write(s)),
    stderr: io.stderr ?? ((s) => process.stderr.write(s)),
    run: io.run ?? runCommand,
    fetch: io.fetch ?? fetch,
    forge: io.forge,
  };
  try {
    const opts = parseVerifyArgs(argv);
    return opts.check ? await checkRun(opts, full) : await recordRun(opts, full);
  } catch (error) {
    full.stderr(`harness: ${error.message}\n`);
    return 2;
  }
}
