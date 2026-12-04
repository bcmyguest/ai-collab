import assert from "node:assert/strict";
import { test, after } from "node:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureCodexMcpServers, setup } from "../lib/setup.ts";
import { installOpenCode } from "../lib/install-opencode.ts";
import { installCursorPlugin } from "../lib/install-cursor.ts";
import { tempDir } from "./helpers/tmp.mjs";

function harness(bins, { turns = [] } = {}) {
  const home = tempDir({ after }, "temmo-rename-");
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  const which = (bin) => (bins.includes(bin) ? `/bin/${bin}` : "");
  let text = "";
  const out = { write: (s) => { text += s; } };
  const asked = [];
  const opts = { env: { HOME: home, PATH: "/bin" }, home, out, run, which, turns: async () => { asked.push(1); return turns; } };
  return { home, calls, asked, opts, text: () => text };
}

const units = (home) => path.join(home, ".config", "systemd", "user");

/** An install from before the rename: config with defaults.json, state, share, and its user units. */
function oldInstall(home) {
  const config = path.join(home, ".config", "ai-collab");
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "bus-token"), "tk_old\n");
  writeFileSync(path.join(config, "defaults.json"), JSON.stringify({ url: "http://127.0.0.1:8794", tokenFile: path.join(config, "bus-token") }));
  mkdirSync(path.join(home, ".local", "state", "ai-collab", "postgres"), { recursive: true });
  writeFileSync(path.join(home, ".local", "state", "ai-collab", "runner.db"), "db");
  mkdirSync(path.join(home, ".local", "share", "ai-collab", "tasks"), { recursive: true });
  writeFileSync(path.join(home, ".local", "share", "ai-collab", "tasks", "demo.json"), "[]");
  mkdirSync(path.join(units(home), "ai-collab-runner.service.d"), { recursive: true });
  writeFileSync(path.join(units(home), "ai-collab-bus.service"), "[Unit]\nDescription=AI Collab message bus\n[Service]\nExecStart=/usr/bin/node /opt/app/scripts/ai-collab-bus.mjs\nEnvironment=AI_COLLAB_BUS_PORT=8794\n");
  writeFileSync(path.join(units(home), "ai-collab-ui.service"), "[Service]\nEnvironment=AI_COLLAB_UI_ORIGIN=https://box.ts.net\n");
  writeFileSync(path.join(units(home), "ai-collab-runner.service"), "[Service]\nWorkingDirectory=%h/ai-collab\nExecStart=/usr/bin/node %h/ai-collab/runner/main.mjs\n");
  writeFileSync(path.join(units(home), "ai-collab-runner.service.d", "deploy.conf"), "[Service]\nEnvironment=AI_COLLAB_STATE_DIR=%h/.local/state/ai-collab\n");
}

test("setup moves each old ai-collab dir to temmo once and leaves a symlink at the old path", async () => {
  const h = harness([]);
  oldInstall(h.home);
  assert.equal(await setup(["--no-ui", "--agent", "opencode"], h.opts), 0);
  for (const base of [[".config"], [".local", "state"], [".local", "share"]]) {
    const from = path.join(h.home, ...base, "ai-collab");
    const to = path.join(h.home, ...base, "temmo");
    assert.ok(lstatSync(from).isSymbolicLink(), `${from} is a symlink`);
    assert.equal(readlinkSync(from), to);
    assert.ok(lstatSync(to).isDirectory(), `${to} is a directory`);
  }
  assert.equal(readFileSync(path.join(h.home, ".config", "temmo", "bus-token"), "utf8"), "tk_old\n");
  // A session started before the rename still reads through the old paths.
  assert.equal(readFileSync(path.join(h.home, ".config", "ai-collab", "bus-token"), "utf8"), "tk_old\n");
  assert.equal(readFileSync(path.join(h.home, ".local", "share", "ai-collab", "tasks", "demo.json"), "utf8"), "[]");
  assert.equal(readFileSync(path.join(h.home, ".local", "state", "ai-collab", "runner.db"), "utf8"), "db");
  assert.match(h.text(), /rename: moved .*\.config\/ai-collab to .*\.config\/temmo and linked the old path/);
  assert.match(h.text(), /bus: using http:\/\/127\.0\.0\.1:8794/);

  const before = h.text();
  assert.equal(await setup(["--no-ui", "--agent", "opencode"], h.opts), 0);
  assert.doesNotMatch(h.text().slice(before.length), /rename:/);
  assert.ok(lstatSync(path.join(h.home, ".config", "ai-collab")).isSymbolicLink());
});

test("setup leaves both dirs alone when the old and the new one exist", async () => {
  const h = harness([]);
  oldInstall(h.home);
  mkdirSync(path.join(h.home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(h.home, ".config", "temmo", "keep"), "new");
  await setup(["--no-ui", "--agent", "opencode"], h.opts);
  assert.ok(lstatSync(path.join(h.home, ".config", "ai-collab")).isDirectory());
  assert.ok(!lstatSync(path.join(h.home, ".config", "ai-collab")).isSymbolicLink());
  assert.equal(readFileSync(path.join(h.home, ".config", "temmo", "keep"), "utf8"), "new");
  assert.match(h.text(), /rename: .*\.config\/ai-collab and .*\.config\/temmo both exist; merge them by hand/);
  // The other kinds still move.
  assert.ok(lstatSync(path.join(h.home, ".local", "state", "ai-collab")).isSymbolicLink());
});

test("setup stops and disables the old units, installs temmo units with renamed names, and starts them", async () => {
  const h = harness(["systemctl"]);
  oldInstall(h.home);
  assert.equal(await setup(["--no-ui", "--agent", "opencode"], h.opts), 0);
  for (const role of ["bus", "ui", "runner"]) {
    assert.ok(!existsSync(path.join(units(h.home), `ai-collab-${role}.service`)), `ai-collab-${role} removed`);
    assert.ok(existsSync(path.join(units(h.home), `temmo-${role}.service`)), `temmo-${role} written`);
    assert.ok(h.calls.includes(`systemctl --user disable --now ai-collab-${role}`));
    assert.ok(h.calls.includes(`systemctl --user enable --now temmo-${role}`));
    assert.ok(h.calls.indexOf(`systemctl --user disable --now ai-collab-${role}`) < h.calls.indexOf(`systemctl --user enable --now temmo-${role}`));
  }
  const bus = readFileSync(path.join(units(h.home), "temmo-bus.service"), "utf8");
  assert.match(bus, /Description=Temmo message bus/);
  assert.match(bus, /ExecStart=\/usr\/bin\/node \/opt\/app\/scripts\/temmo-bus\.mjs/);
  assert.match(bus, /Environment=TEMMO_BUS_PORT=8794/);
  assert.match(readFileSync(path.join(units(h.home), "temmo-ui.service"), "utf8"), /Environment=TEMMO_UI_ORIGIN=https:\/\/box\.ts\.net/);
  // The checkout path is the operator's clone, not a product dir: it stays.
  assert.match(readFileSync(path.join(units(h.home), "temmo-runner.service"), "utf8"), /ExecStart=\/usr\/bin\/node %h\/ai-collab\/runner\/main\.mjs/);
  assert.equal(readFileSync(path.join(units(h.home), "temmo-runner.service.d", "deploy.conf"), "utf8"), "[Service]\nEnvironment=TEMMO_STATE_DIR=%h/.local/state/temmo\n");
  assert.ok(!existsSync(path.join(units(h.home), "ai-collab-runner.service.d")));
  assert.match(h.text(), /rename: replaced ai-collab-runner with temmo-runner/);

  h.calls.length = 0;
  assert.equal(await setup(["--no-ui", "--agent", "opencode"], h.opts), 0);
  assert.ok(!h.calls.some((c) => c.startsWith("systemctl")), "a rerun touches no unit");
});

test("setup moves the dirs only after every old unit is stopped, and before the new units start", async () => {
  const h = harness(["systemctl"]);
  oldInstall(h.home);
  const seen = [];
  const run = h.opts.run;
  h.opts.run = (cmd, args) => {
    if (cmd === "systemctl" && /^(disable|enable)$/.test(args[1])) seen.push(`${args[1]} ${args[3]} moved=${lstatSync(path.join(h.home, ".local", "state", "ai-collab")).isSymbolicLink()}`);
    return run(cmd, args);
  };
  assert.equal(await setup(["--no-ui", "--agent", "opencode"], h.opts), 0);
  for (const role of ["bus", "ui", "runner"]) {
    assert.ok(seen.includes(`disable ai-collab-${role} moved=false`), seen.join("\n"));
    assert.ok(seen.includes(`enable temmo-${role} moved=true`), seen.join("\n"));
  }
});

test("setup keeps the old units while runner turns are in flight, and --force swaps them anyway", async () => {
  const h = harness(["systemctl"], { turns: ["claude#abc"] });
  oldInstall(h.home);
  await setup(["--no-ui", "--agent", "opencode"], h.opts);
  assert.ok(existsSync(path.join(units(h.home), "ai-collab-runner.service")));
  assert.ok(!existsSync(path.join(units(h.home), "temmo-runner.service")));
  assert.ok(!h.calls.some((c) => c.includes("disable")));
  assert.match(h.text(), /rename: 1 runner turn\(s\) in flight \(claude#abc\); the old units and dirs stay until a rerun when idle, or --force/);
  // The running services still write to the old dirs, so they stay put until the units can stop.
  assert.ok(!lstatSync(path.join(h.home, ".config", "ai-collab")).isSymbolicLink());
  assert.ok(!existsSync(path.join(h.home, ".config", "temmo")));

  await setup(["--no-ui", "--agent", "opencode", "--force"], h.opts);
  assert.ok(existsSync(path.join(units(h.home), "temmo-runner.service")));
  assert.ok(h.calls.includes("systemctl --user disable --now ai-collab-runner"));
});

test("setup uninstalls the old ai-collab Claude plugin and marketplace when Claude still records them", async () => {
  const h = harness(["systemctl", "claude"]);
  oldInstall(h.home);
  mkdirSync(path.join(h.home, ".claude", "plugins"), { recursive: true });
  writeFileSync(path.join(h.home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "ai-collab@ai-collab": [{}] } }));
  await setup(["--no-ui", "--agent", "claude"], h.opts);
  const install = h.calls.indexOf("claude plugin install temmo@temmo");
  assert.ok(install >= 0);
  assert.ok(h.calls.indexOf("claude plugin uninstall ai-collab@ai-collab") > install, "the old plugin goes after the new one is in");
  assert.ok(h.calls.includes("claude plugin marketplace remove ai-collab"));
  assert.match(h.text(), /claude: installed; removed the old ai-collab plugin/);

  const clean = harness(["systemctl", "claude"]);
  await setup(["--no-ui", "--agent", "claude"], clean.opts);
  assert.ok(!clean.calls.some((c) => c.includes("ai-collab")), "a fresh install removes nothing");
});

test("the Codex config fragment an ai-collab install wrote is replaced by the temmo one", () => {
  const dir = tempDir({ after }, "temmo-codex-");
  const file = path.join(dir, "config.toml");
  writeFileSync(file, [
    'model = "x"', "",
    "# BEGIN AI-COLLAB MANAGED CODEX CONFIG FRAGMENT", "[mcp_servers.ai-collab]", 'command = "node"', "# END AI-COLLAB MANAGED CODEX CONFIG FRAGMENT", "",
    "[other]", "a = 1", "",
  ].join("\n"));
  assert.equal(ensureCodexMcpServers(file, "/p"), "updated");
  const text = readFileSync(file, "utf8");
  assert.doesNotMatch(text, /ai-collab/);
  assert.match(text, /\[mcp_servers\.temmo\]/);
  assert.match(text, /model = "x"/);
  assert.match(text, /\[other\]\na = 1/);
  assert.equal(ensureCodexMcpServers(file, "/p"), "kept");
});

test("OpenCode and Cursor installs drop what an ai-collab install left", () => {
  const home = tempDir({ after }, "temmo-plugins-");
  const oc = path.join(home, ".config", "opencode");
  mkdirSync(path.join(oc, "plugins"), { recursive: true });
  writeFileSync(path.join(oc, "plugins", "ai-collab.js"), "// ai-collab-managed: old shim\n");
  writeFileSync(path.join(oc, "opencode.json"), JSON.stringify({ mcp: { servers: { "ai-collab": { type: "local" }, "ai-collab-code": { type: "local" }, mine: { type: "local" } } } }));
  const src = path.resolve(".");
  assert.equal(installOpenCode({ home, src }).ok, true);
  assert.ok(!existsSync(path.join(oc, "plugins", "ai-collab.js")));
  assert.ok(existsSync(path.join(oc, "plugins", "temmo.js")));
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(oc, "opencode.json"), "utf8")).mcp.servers).sort(), ["mine", "temmo", "temmo-code"]);

  const local = path.join(home, ".cursor", "plugins", "local");
  mkdirSync(path.join(local, "ai-collab"), { recursive: true });
  writeFileSync(path.join(home, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { stop: [{ command: `${local}/ai-collab/scripts/ai-collab-hook --host cursor` }, { command: "mine" }] } }));
  assert.equal(installCursorPlugin({ home, importMetaUrl: import.meta.url, copy: true }).ok, true);
  assert.ok(!existsSync(path.join(local, "ai-collab")));
  assert.ok(existsSync(path.join(local, "temmo")));
  const stop = JSON.parse(readFileSync(path.join(home, ".cursor", "hooks.json"), "utf8")).hooks.stop.map((h) => h.command);
  assert.ok(stop.includes("mine"));
  assert.ok(!stop.some((c) => c.includes("ai-collab")), "old hook entries are replaced");
});
