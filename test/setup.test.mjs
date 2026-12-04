import assert from "node:assert/strict";
import { test, after } from "node:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PLUGIN_COPY_MAX_BYTES, packPluginCopy, setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

function harness(bins) {
  const home = tempDir({ after }, "ai-collab-setup-");
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  const which = (bin) => (bins.includes(bin) ? `/bin/${bin}` : "");
  let text = "";
  const out = { write: (s) => { text += s; } };
  return { home, calls, opts: { env: { HOME: home, PATH: "/bin" }, home, out, run, which }, text: () => text };
}

test("setup installs the bus service, stores a private token, writes defaults.json, and installs plugins per harness", async () => {
  const h = harness(["systemctl", "claude", "codex"]);
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  const tokenFile = path.join(h.home, ".config", "ai-collab", "bus-token");
  const token = readFileSync(tokenFile, "utf8");
  assert.match(token, /^tk_[a-z0-9]{29}\n$/);
  assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  const defaults = JSON.parse(readFileSync(path.join(h.home, ".config", "ai-collab", "defaults.json"), "utf8"));
  assert.deepEqual(defaults, { url: "http://127.0.0.1:8794", tokenFile, peers: "claude,codex" });
  const unit = readFileSync(path.join(h.home, ".config", "systemd", "user", "ai-collab-bus.service"), "utf8");
  assert.match(unit, /ExecStart=\S+ .*scripts\/ai-collab-bus\.mjs/);
  assert.match(unit, /Environment=AI_COLLAB_BUS_PORT=8794/);
  assert.ok(h.calls.includes("systemctl --user enable --now ai-collab-bus"));
  assert.ok(h.calls.includes("claude plugin install ai-collab@ai-collab"));
  assert.ok(h.calls.includes("codex plugin add ai-collab@ai-collab"));
  assert.doesNotMatch(h.text(), new RegExp(token.trim()));
  assert.match(h.text(), /tailscale serve/);
});

test("a rerun reuses defaults.json and starts nothing new", async () => {
  const h = harness(["systemctl"]);
  await setup(["--no-ui"], h.opts);
  h.calls.length = 0;
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.deepEqual(h.calls, []);
  assert.match(h.text(), /bus: using http:\/\/127\.0\.0\.1:8794/);
});

test("without systemd the bus step prints the manual command and setup continues", async () => {
  const h = harness([]);
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  assert.match(h.text(), /bus: no systemd: run `node .*scripts\/ai-collab-bus\.mjs` in the background/);
});

test("--agent picks the harnesses; claude without its CLI is skipped with a note; unknown names fail", async () => {
  const h = harness(["systemctl", "codex"]);
  assert.equal(await setup(["--no-ui", "--agent", "claude,opencode"], h.opts), 0);
  assert.ok(!h.calls.some(c => c.startsWith("codex ")), "codex not picked");
  assert.match(h.text(), /claude: claude not found on PATH/);
  assert.match(h.text(), /opencode: installed/);
  const bad = harness(["systemctl"]);
  assert.equal(await setup(["--agent", "vim"], bad.opts), 2);
  assert.match(bad.text(), /unknown --agent vim/);
});

test("run from the npx cache, setup copies itself to a stable folder and reruns from there", async () => {
  const h = harness(["systemctl"]);
  const cache = path.join(h.home, ".npm", "_npx", "abc", "node_modules", "ai-collab");
  mkdirSync(path.join(cache, "scripts"), { recursive: true });
  mkdirSync(path.join(cache, "node_modules", "next"), { recursive: true });
  writeFileSync(path.join(cache, "package.json"), "{}");
  assert.equal(await setup(["--agent", "cursor"], { ...h.opts, root: cache }), 0);
  const app = path.join(h.home, ".local", "share", "ai-collab", "app");
  assert.ok(existsSync(path.join(app, "package.json")));
  assert.ok(!existsSync(path.join(app, "node_modules")), "dependencies are installed fresh, not copied");
  assert.deepEqual(h.calls.map(c => c.replace(process.execPath, "node")), ["npm install --omit=dev --no-audit --no-fund", `node ${path.join(app, "scripts", "ai-collab.mjs")} setup --agent cursor`]);
});

test("setup adds a clean plugin copy as the Claude and Codex marketplace, never the checkout itself", async () => {
  const h = harness(["systemctl", "claude", "codex"]);
  assert.equal(await setup(["--no-ui"], h.opts), 0);
  const share = path.join(h.home, ".local", "share", "ai-collab");
  assert.ok(h.calls.includes(`claude plugin marketplace add ${path.join(share, "claude-plugin")}`));
  assert.ok(h.calls.includes(`codex plugin marketplace add ${path.join(share, "codex-plugin")}`));
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  assert.ok(!h.calls.some(c => c.endsWith(`marketplace add ${root}`)), "the checkout, with its worktrees, is never the marketplace");
});

test("packPluginCopy copies only the package files list: no node_modules, worktrees or build output", (t) => {
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const dest = path.join(tempDir(t, "ai-collab-pack-"), "claude-plugin");
  const { bytes } = packPluginCopy(root, dest);
  for (const file of [".claude-plugin/plugin.json", ".mcp.json", "package.json", "scripts/ai-collab-code-mcp.mjs", "hooks/hooks.json"]) {
    assert.ok(existsSync(path.join(dest, file)), file);
  }
  for (const gone of ["node_modules", ".claude", ".git", "web/.next", "test"]) assert.ok(!existsSync(path.join(dest, gone)), gone);
  assert.ok(bytes < PLUGIN_COPY_MAX_BYTES);
});

test("a rerun with the Claude plugin already installed updates the marketplace and the installed plugin", async () => {
  const h = harness(["systemctl", "claude"]);
  const run = h.opts.run;
  h.opts.run = (cmd, args) => {
    run(cmd, args);
    const already = cmd === "claude" && (args[1] === "install" || args[2] === "add");
    return { code: already ? 1 : 0, stdout: already ? "already installed\n" : "", stderr: "" };
  };
  assert.equal(await setup(["--no-ui", "--agent", "claude"], h.opts), 0);
  const claude = h.calls.filter(c => c.startsWith("claude "));
  assert.deepEqual(claude.slice(1), ["claude plugin install ai-collab@ai-collab", "claude plugin marketplace update ai-collab", "claude plugin update ai-collab@ai-collab"]);
});

test("a failed Claude plugin update is reported", async () => {
  const h = harness(["systemctl", "claude"]);
  h.opts.run = (cmd, args) => {
    h.calls.push([cmd, ...args].join(" "));
    const fail = cmd === "claude" && args[1] === "update";
    return { code: fail ? 1 : 0, stdout: "", stderr: fail ? "boom\n" : "" };
  };
  assert.equal(await setup(["--no-ui", "--agent", "claude"], h.opts), 0);
  assert.match(h.text(), /claude: .*claude plugin update ai-collab@ai-collab failed: boom/);
});
