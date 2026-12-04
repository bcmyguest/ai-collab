import assert from "node:assert/strict";
import { test, after } from "node:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setup } from "../lib/setup.ts";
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

test("setup keeps the old units while runner turns are in flight, and --force swaps them anyway", async () => {
  const h = harness(["systemctl"], { turns: ["claude#abc"] });
  oldInstall(h.home);
  await setup(["--no-ui", "--agent", "opencode"], h.opts);
  assert.ok(existsSync(path.join(units(h.home), "ai-collab-runner.service")));
  assert.ok(!existsSync(path.join(units(h.home), "temmo-runner.service")));
  assert.ok(!h.calls.some((c) => c.includes("disable")));
  assert.match(h.text(), /rename: 1 runner turn\(s\) in flight \(claude#abc\); the old units stay until a rerun when idle, or --force/);
  // The dirs move regardless: the old paths stay valid through the links.
  assert.ok(lstatSync(path.join(h.home, ".config", "ai-collab")).isSymbolicLink());

  await setup(["--no-ui", "--agent", "opencode", "--force"], h.opts);
  assert.ok(existsSync(path.join(units(h.home), "temmo-runner.service")));
  assert.ok(h.calls.includes("systemctl --user disable --now ai-collab-runner"));
});
