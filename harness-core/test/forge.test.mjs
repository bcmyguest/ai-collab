import { test } from "node:test";
import assert from "node:assert/strict";
import { azureAuth, azureForge, createForge, forgeFor, githubForge, originHost, parseAzureRemote } from "../forge.mjs";

const HEAD = "d".repeat(40);

function fakeResponse(json, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => json };
}

test("forgeFor picks the forge from the origin host", () => {
  assert.equal(forgeFor("https://github.com/owner/repo.git"), "github");
  assert.equal(forgeFor("git@github.com:owner/repo.git"), "github");
  assert.equal(forgeFor("https://dev.azure.com/org/project/_git/repo"), "azure");
  assert.equal(forgeFor("https://org.visualstudio.com/project/_git/repo"), "azure");
  assert.equal(forgeFor("https://gitlab.example.com/owner/repo.git"), null);
});

test("originHost reads https, user-prefixed and scp-style remotes", () => {
  assert.equal(originHost("https://dev.azure.com/org/project/_git/repo"), "dev.azure.com");
  assert.equal(originHost("https://contoso@dev.azure.com/org/project/_git/repo"), "dev.azure.com");
  assert.equal(originHost("git@github.com:owner/repo.git"), "github.com");
});

test("parseAzureRemote reads org, project and repo from both documented forms", () => {
  assert.deepEqual(parseAzureRemote("https://dev.azure.com/myorg/myproject/_git/myrepo"), {
    org: "myorg", project: "myproject", repo: "myrepo",
  });
  assert.deepEqual(parseAzureRemote("https://contoso@dev.azure.com/myorg/myproject/_git/myrepo"), {
    org: "myorg", project: "myproject", repo: "myrepo",
  });
});

test("parseAzureRemote decodes names and reads the legacy visualstudio.com form", () => {
  assert.deepEqual(parseAzureRemote("https://dev.azure.com/myorg/My%20Project/_git/my-repo"), {
    org: "myorg", project: "My Project", repo: "my-repo",
  });
  assert.deepEqual(parseAzureRemote("https://myorg.visualstudio.com/DefaultCollection/proj/_git/repo"), {
    org: "myorg", project: "proj", repo: "repo",
  });
});

test("parseAzureRemote rejects forms it does not read", () => {
  assert.equal(parseAzureRemote("git@ssh.dev.azure.com:v3/myorg/myproject/myrepo"), null);
  assert.equal(parseAzureRemote("https://dev.azure.com/myorg/myproject/myrepo"), null);
});

test("createForge returns null for an unknown host and an adapter for each known one", () => {
  assert.equal(createForge({ url: "https://gitlab.example.com/a/b.git", cwd: "/r" }), null);
  assert.equal(createForge({ url: null, cwd: "/r" }), null);
  const gh = createForge({ url: "https://github.com/a/b.git", cwd: "/r", run: () => ({ status: 0, stdout: "" }) });
  assert.equal(gh.bodyLimit, Infinity);
  const az = createForge({ url: "https://dev.azure.com/o/p/_git/r", cwd: "/r", env: {}, run: () => ({ status: 0, stdout: "" }), fetch: async () => fakeResponse({}) });
  assert.equal(az.bodyLimit, 4000);
});

test("azureAuth prefers AZURE_DEVOPS_EXT_PAT, then SYSTEM_ACCESSTOKEN, then git credential", () => {
  let calls = 0;
  const run = () => { calls++; return { status: 0, stdout: "password=from-git\n" }; };
  assert.equal(azureAuth({ host: "dev.azure.com", env: { AZURE_DEVOPS_EXT_PAT: "pat1", SYSTEM_ACCESSTOKEN: "sys" }, run }), `Basic ${Buffer.from(":pat1").toString("base64")}`);
  assert.equal(azureAuth({ host: "dev.azure.com", env: { SYSTEM_ACCESSTOKEN: "sys" }, run }), "Bearer sys");
  assert.equal(calls, 0);
  assert.equal(azureAuth({ host: "dev.azure.com", env: {}, run }), `Basic ${Buffer.from(":from-git").toString("base64")}`);
  assert.equal(calls, 1);
});

test("azureAuth sends the host and disables prompts to git credential fill", () => {
  let seen;
  const run = (file, args, opts) => { seen = { file, args, opts }; return { status: 0, stdout: "password=x\n" }; };
  azureAuth({ host: "dev.azure.com", env: {}, run, cwd: "/r" });
  assert.deepEqual([seen.file, seen.args], ["git", ["credential", "fill"]]);
  assert.equal(seen.opts.input, "protocol=https\nhost=dev.azure.com\n\n");
  assert.equal(seen.opts.env.GIT_TERMINAL_PROMPT, "0");
});

test("azureAuth fails without leaking any token when nothing is configured", () => {
  assert.throws(
    () => azureAuth({ host: "dev.azure.com", env: {}, run: () => ({ status: 1, stdout: "" }) }),
    /no Azure DevOps token/,
  );
});

test("azureForge finds the active PR by branch, then reads it by id for the full description", async () => {
  const calls = [];
  const send = async (url, init) => {
    calls.push({ url, init });
    if (url.includes("searchCriteria")) return fakeResponse({ value: [{ pullRequestId: 12, description: "trunc" }], count: 1 });
    return fakeResponse({ pullRequestId: 12, description: "full body", lastMergeSourceCommit: { commitId: HEAD } });
  };
  const forge = azureForge({ org: "myorg", project: "My Project", repo: "repo", host: "dev.azure.com", env: { SYSTEM_ACCESSTOKEN: "t" }, cwd: "/r", fetch: send });
  const found = await forge.find({ pr: null, branch: "feat/x" });
  assert.deepEqual(found, { number: 12, body: "full body", head: HEAD });
  assert.equal(
    calls[0].url,
    "https://dev.azure.com/myorg/My%20Project/_apis/git/repositories/repo/pullrequests?searchCriteria.sourceRefName=refs%2Fheads%2Ffeat%2Fx&searchCriteria.status=active&api-version=7.1",
  );
  assert.equal(calls[1].url, "https://dev.azure.com/myorg/My%20Project/_apis/git/repositories/repo/pullrequests/12?api-version=7.1");
  assert.equal(calls[0].init.headers.Authorization, "Bearer t");
  assert.equal(calls[0].init.method, "GET");
});

test("azureForge returns null when no active PR matches the branch", async () => {
  const forge = azureForge({ org: "o", project: "p", repo: "r", host: "dev.azure.com", env: { SYSTEM_ACCESSTOKEN: "t" }, cwd: "/r", fetch: async () => fakeResponse({ value: [], count: 0 }) });
  assert.equal(await forge.find({ pr: null, branch: "feat/x" }), null);
  assert.equal(await forge.find({ pr: null, branch: null }), null);
});

test("azureForge writes the description with PATCH and a JSON body", async () => {
  const calls = [];
  const forge = azureForge({ org: "o", project: "p", repo: "r", host: "dev.azure.com", env: { SYSTEM_ACCESSTOKEN: "t" }, cwd: "/r", fetch: async (url, init) => { calls.push({ url, init }); return fakeResponse({}); } });
  await forge.write({ number: 5, body: "hello" });
  assert.equal(calls[0].url, "https://dev.azure.com/o/p/_apis/git/repositories/r/pullrequests/5?api-version=7.1");
  assert.equal(calls[0].init.method, "PATCH");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), { description: "hello" });
});

test("azureForge errors carry the status but never the token", async () => {
  const forge = azureForge({ org: "o", project: "p", repo: "r", host: "dev.azure.com", env: { AZURE_DEVOPS_EXT_PAT: "secret-pat" }, cwd: "/r", fetch: async () => fakeResponse({}, 401) });
  await assert.rejects(forge.write({ number: 1, body: "x" }), (error) => {
    assert.match(error.message, /HTTP 401/);
    assert.ok(!error.message.includes("secret-pat"));
    return true;
  });
});

test("githubForge reads the PR with gh pr view and returns number, body and head", async () => {
  const calls = [];
  const run = (file, args) => {
    calls.push([file, args]);
    return { status: 0, stdout: JSON.stringify({ number: 8, body: null, headRefOid: HEAD }), stderr: "" };
  };
  const forge = githubForge({ cwd: "/r", run });
  assert.deepEqual(await forge.find({ pr: 8 }), { number: 8, body: "", head: HEAD });
  assert.deepEqual(calls[0], ["gh", ["pr", "view", "8", "--json", "number,body,headRefOid"]]);
  await forge.find({ pr: null });
  assert.deepEqual(calls[1], ["gh", ["pr", "view", "--json", "number,body,headRefOid"]]);
});

test("githubForge returns null when gh reports no PR for the branch", async () => {
  const forge = githubForge({ cwd: "/r", run: () => ({ status: 1, stdout: "", stderr: 'no pull requests found for branch "x"' }) });
  assert.equal(await forge.find({ pr: null }), null);
});

test("githubForge surfaces other gh failures", async () => {
  const forge = githubForge({ cwd: "/r", run: () => ({ status: 4, stdout: "", stderr: "To get started, run gh auth login\n" }) });
  await assert.rejects(forge.find({ pr: null }), /gh pr view failed: To get started/);
});

test("githubForge writes the body through --body-file and removes the file", async () => {
  let file;
  const forge = githubForge({
    cwd: "/r",
    run: (cmd, args) => {
      file = args[args.indexOf("--body-file") + 1];
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  await forge.write({ number: 3, body: "the body" });
  assert.equal(file.endsWith("body.md"), true);
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(file), false);
});
