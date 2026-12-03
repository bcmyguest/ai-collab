/**
 * Harness² v2 forge adapters (docs/harness2-v2.md step 2): GitHub through gh, Azure DevOps through REST.
 * Each forge exposes find({pr, branch}) -> {number, body, head} | null and write({number, body}).
 * Plain node ESM; spawn and fetch are injected so tests run without network or gh.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const AZURE_API = "api-version=7.1";
const AZURE_BODY_LIMIT = 4000;

/** Runs a command and returns {status, stdout, stderr}; throws when the program cannot start. */
export function runCommand(file, args, { cwd, env, input } = {}) {
  const r = spawnSync(file, args, { cwd, env, input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function firstLine(text) {
  return String(text).trim().split("\n")[0] ?? "";
}

/** The origin remote URL, or null when the checkout has none. */
export function originUrl({ cwd, run = runCommand }) {
  const r = run("git", ["remote", "get-url", "origin"], { cwd });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The host of a git remote: https, ssh:// and scp-style (git@host:path) forms. */
export function originHost(url) {
  if (!url.includes("://")) return /^(?:[^@/\s]+@)?([^:/\s]+):/.exec(url)?.[1] ?? null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** "github", "azure" or null, from the origin host. */
export function forgeFor(url) {
  const host = originHost(url);
  if (host === "github.com") return "github";
  if (host === "dev.azure.com" || host?.endsWith(".visualstudio.com")) return "azure";
  return null;
}

/** Organization, project and repository of an Azure DevOps https remote; null when the form is not recognized. */
export function parseAzureRemote(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  const i = parts.indexOf("_git");
  if (i < 1 || i !== parts.length - 2) return null;
  const repo = parts[i + 1];
  if (u.hostname === "dev.azure.com" && i === 2) return { org: parts[0], project: parts[1], repo };
  if (u.hostname.endsWith(".visualstudio.com")) return { org: u.hostname.split(".")[0], project: parts[i - 1], repo };
  return null;
}

const basic = (token) => `Basic ${Buffer.from(`:${token}`).toString("base64")}`;

/**
 * The Authorization header for Azure DevOps: AZURE_DEVOPS_EXT_PAT (basic), then SYSTEM_ACCESSTOKEN
 * (bearer, Azure Pipelines), then the password git credential fill returns for the host (basic).
 */
export function azureAuth({ host, env, run = runCommand, cwd }) {
  if (env.AZURE_DEVOPS_EXT_PAT) return basic(env.AZURE_DEVOPS_EXT_PAT);
  if (env.SYSTEM_ACCESSTOKEN) return `Bearer ${env.SYSTEM_ACCESSTOKEN}`;
  // Never prompt: a non-interactive run must fail, not wait for a credential window.
  const r = run("git", ["credential", "fill"], {
    cwd,
    env: { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" },
    input: `protocol=https\nhost=${host}\n\n`,
  });
  const password = r.status === 0 ? /^password=(.*?)\r?$/m.exec(r.stdout)?.[1] : undefined;
  if (password) return basic(password);
  throw new Error(`no Azure DevOps token: set AZURE_DEVOPS_EXT_PAT or SYSTEM_ACCESSTOKEN, or sign in to git for ${host}`);
}

/** The gh adapter: gh pr view and gh pr edit in the checkout's repository. */
export function githubForge({ cwd, run = runCommand }) {
  return {
    bodyLimit: Infinity,
    async find({ pr }) {
      const args = ["pr", "view", ...(pr ? [String(pr)] : []), "--json", "number,body,headRefOid"];
      const r = run("gh", args, { cwd });
      if (r.status !== 0) {
        if (/no pull requests found/i.test(r.stderr)) return null;
        throw new Error(`gh pr view failed: ${firstLine(r.stderr) || `exit ${r.status}`}`);
      }
      const found = JSON.parse(r.stdout);
      return { number: found.number, body: found.body ?? "", head: found.headRefOid };
    },
    async write({ number, body }) {
      const dir = mkdtempSync(path.join(tmpdir(), "harness-verify-"));
      try {
        const file = path.join(dir, "body.md");
        writeFileSync(file, body);
        const r = run("gh", ["pr", "edit", String(number), "--body-file", file], { cwd });
        if (r.status !== 0) throw new Error(`gh pr edit failed: ${firstLine(r.stderr) || `exit ${r.status}`}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * The Azure DevOps REST adapter. Lists active PRs by source branch, reads one PR by id for its full
 * description (the list truncates it), and patches the description. Docs: learn.microsoft.com,
 * "Pull Requests - Get Pull Requests", "Get Pull Request" and "Update" (api-version 7.1).
 */
export function azureForge({ org, project, repo, host, env, run = runCommand, cwd, fetch: send = fetch }) {
  const root = `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repo)}`;
  let auth;
  async function request(method, pathAndQuery, json) {
    auth ??= azureAuth({ host, env, run, cwd });
    const headers = { Authorization: auth, Accept: "application/json" };
    if (json !== undefined) headers["Content-Type"] = "application/json";
    const res = await send(`${root}${pathAndQuery}`, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    if (!res.ok) throw new Error(`Azure DevOps ${method} ${pathAndQuery.split("?")[0]} returned HTTP ${res.status}`);
    return res.json();
  }
  return {
    bodyLimit: AZURE_BODY_LIMIT,
    async find({ pr, branch }) {
      let id = pr;
      if (!id) {
        if (!branch) return null;
        const ref = encodeURIComponent(`refs/heads/${branch}`);
        const list = await request("GET", `/pullrequests?searchCriteria.sourceRefName=${ref}&searchCriteria.status=active&${AZURE_API}`);
        if (!list.value.length) return null;
        id = list.value[0].pullRequestId;
      }
      const full = await request("GET", `/pullrequests/${id}?${AZURE_API}`);
      return {
        number: full.pullRequestId,
        body: full.description ?? "",
        head: full.lastMergeSourceCommit?.commitId ?? null,
      };
    },
    async write({ number, body }) {
      await request("PATCH", `/pullrequests/${number}?${AZURE_API}`, { description: body });
    },
  };
}

/** The forge for an origin URL, or null when origin is neither GitHub nor Azure DevOps. */
export function createForge({ url, cwd, env = process.env, run = runCommand, fetch: send = fetch }) {
  const kind = url ? forgeFor(url) : null;
  if (kind === "github") return githubForge({ cwd, run });
  if (kind === "azure") {
    const repo = parseAzureRemote(url);
    if (!repo) throw new Error("origin is an Azure DevOps URL this adapter cannot parse (use https)");
    return azureForge({ ...repo, host: originHost(url), env, run, cwd, fetch: send });
  }
  return null;
}
