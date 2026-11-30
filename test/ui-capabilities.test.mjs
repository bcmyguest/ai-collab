// UI parity contract: every runner capability an adapter has is offered by its mapped UI controls, and reached by them.
// The map is lib/ui-capabilities.ts; docs/development.md says how to add a control or capability.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXPECTED_FAILURES, UI_CAPABILITIES } from "../lib/ui-capabilities.ts";
import { loadConfig, sessionLabel } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { openshellHarnesses } from "../lib/sessions/launch.ts";
import { writeState } from "../lib/state.ts";
import { createClaudeAdapter } from "../runner/adapters/claude.ts";
import codexAdapter, { APP_SERVER_ARGS } from "../runner/adapters/codex.ts";
import { createOpenCodeAdapter } from "../runner/adapters/opencode.ts";
import cursorAdapter from "../runner/adapters/cursor.mjs";
import { permissionSettings } from "../runner/contract.ts";
import { commandSupport } from "../web/lib/slash-commands.js";
import { RUNNER_PERMISSION_MODES } from "../web/lib/permission-modes.js";
import { canStop } from "../web/lib/session-state.js";
import { createUi } from "../web/server/ui.ts";
import { fakeClaudeQuery } from "./helpers/fake-claude-query.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { firstUpdate } from "./helpers/ui-stream.mjs";

const ADAPTERS = fileURLToPath(new URL("../runner/adapters/", import.meta.url));
const HELPERS = fileURLToPath(new URL("./helpers/", import.meta.url));
const ORIGIN = "http://127.0.0.1:8795";
const SESSION_IDS = {
  claude: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51",
  codex: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a52",
  cursor: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a53",
  opencode: "ses_0123456789abcdefghijKLMN",
  pi: "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a54",
};
const RUNNER_SOURCE = readFileSync(fileURLToPath(new URL("../runner/runner.ts", import.meta.url)), "utf8");
// Bus routes whose runner hop this test checks itself: the runner must hand the capability's input to the adapter.
const BUS_REACHES = { images: () => /\bimages\s*[:,}]/.test(RUNNER_SOURCE) };

const ctxFor = () => ({ emit: () => {}, log: () => {}, signal: new AbortController().signal });

// A loopback OpenCode service with the routes open() needs.
async function fakeOpenCode() {
  const state = tempDir({ after }, "ui-cap-opencode-");
  const server = http.createServer((req, res) => {
    req.resume();
    const send = (value) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (req.url === "/api/event") { res.writeHead(200, { "content-type": "text/event-stream" }); res.write(": connected\n\n"); return; }
    if (req.method === "POST" && req.url === "/api/session") return send({ data: { id: SESSION_IDS.opencode } });
    if (req.url === "/api/info") return send({ version: "2.2.6" });
    return send({ data: [] });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  mkdirSync(join(state, "opencode"), { recursive: true });
  writeFileSync(join(state, "opencode", "service.json"), JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, password: "pw" }));
  return { XDG_STATE_HOME: state, PATH: process.env.PATH };
}

// One handle per harness, opened the way runner/adapters tests open them: fakes only, no harness, no tokens.
const HANDLES = {
  async claude() {
    const adapter = createClaudeAdapter({ query: fakeClaudeQuery().query });
    after(() => adapter.shutdown().catch(() => {}));
    const handle = await adapter.open({ project: "demo", cwd: "/tmp", permissionMode: "auto", permission: { permissionMode: "auto" }, place: "folder", env: { PATH: "/usr/bin" } }, ctxFor());
    return { handle, adapter };
  },
  async codex() {
    const env = { PATH: process.env.PATH, FAKE_CODEX_LOG: join(tempDir({ after }, "ui-cap-codex-"), "fake.log") };
    const fake = join(HELPERS, "fake-codex-app-server.mjs");
    const adapter = codexAdapter({ command: { file: process.execPath, args: [fake, ...APP_SERVER_ARGS], version: [fake, "--version"] } });
    after(() => adapter.shutdown().catch(() => {}));
    const handle = await adapter.open({ project: "p", cwd: "/tmp", place: "folder", permissionMode: "auto", permission: permissionSettings("codex", "auto", "folder").settings, env }, ctxFor());
    return { handle, adapter };
  },
  async opencode() {
    const adapter = createOpenCodeAdapter({ env: await fakeOpenCode() });
    after(() => adapter.shutdown().catch(() => {}));
    const handle = await adapter.open({ cwd: "/tmp", permission: { autoReply: [], reply: "once" } }, ctxFor());
    return { handle, adapter };
  },
  async cursor() {
    const home = tempDir({ after }, "ui-cap-cursor-");
    const env = { PATH: process.env.PATH, HOME: home, AI_COLLAB_CURSOR_BIN: join(HELPERS, "fake-cursor-agent.mjs"), FAKE_CURSOR_LOG: join(home, "cursor.log") };
    const adapter = cursorAdapter({ env });
    after(() => adapter.shutdown().catch(() => {}));
    const handle = await adapter.open({ project: "demo", cwd: home, permissionMode: "supervised", permission: { force: false }, place: "folder", env }, ctxFor());
    return { handle, adapter };
  },
  async pi() {
    // Imported here: pi.ts lands on main after this test's first base.
    const [{ createPiAdapter }, { PERMISSION_TABLE }] = await Promise.all([import("../runner/adapters/pi.ts"), import("../runner/contract.ts")]);
    const dir = tempDir({ after }, "ui-cap-pi-");
    const env = { PATH: process.env.PATH, FAKE_PI_LOG: join(dir, "pi.log") };
    const adapter = createPiAdapter({ env, stateDir: dir, bin: join(HELPERS, "fake-pi.mjs") });
    after(() => adapter.shutdown().catch(() => {}));
    const handle = await adapter.open({ project: "demo", cwd: dir, permissionMode: "supervised", permission: PERMISSION_TABLE.pi.supervised, place: "folder", env }, ctxFor());
    return { handle, adapter };
  },
};

// Every runner/adapters file with a default factory is a harness; its capabilities are the ones the runner loads.
async function harnessAdapters() {
  const found = [];
  for (const file of readdirSync(ADAPTERS).filter((name) => /\.(ts|mjs)$/.test(name))) {
    const factory = (await import(join(ADAPTERS, file))).default;
    if (typeof factory === "function") found.push({ file, harness: factory({ env: {} }).harness, capabilities: factory({ env: {} }).capabilities });
  }
  return found;
}

// The UI branch's Actions menu and card mode menu modules, or null until they land.
async function optional(path) {
  return existsSync(fileURLToPath(new URL(path, import.meta.url))) ? import(path) : null;
}
const [actionsModule, cardModule] = await Promise.all([optional("../web/lib/composer-actions.js"), optional("../web/lib/approval-mode.js")]);

const has = (capability, handle, capabilities) => capability.kind === "method" ? typeof handle[capability.name] === "function" : Boolean(capabilities[capability.name]);

// Whether a control is offered for a harness, from the UI code that gates it; undefined when that code is not on this branch.
function offered(control, harness, { modelPicker }) {
  const offer = control.offer;
  if ("slash" in offer) return commandSupport(harness, offer.slash).status !== "unsupported";
  if ("actionsMenu" in offer) {
    const entry = actionsModule?.composerActions(harness, { models: ["sonnet"] }).find((item) => item.name === offer.actionsMenu);
    return actionsModule ? Boolean(entry && (entry.command || entry.values)) : undefined;
  }
  if ("cardModes" in offer) return cardModule ? cardModule.cardModes(harness).length > 0 : undefined;
  if ("modelPicker" in offer) return modelPicker[harness];
  if ("stopButton" in offer) return canStop({ id: `${harness}#${sessionLabel(SESSION_IDS[harness])}`, runnerStatus: "running" }, Date.now());
  if ("openshellStart" in offer) return openshellHarnesses({}).includes(harness);
  return true;
}

const expectedFor = (harness, capability, control, check) => EXPECTED_FAILURES.find((e) => e.harness === harness && e.capability === capability && e.control === control && e.check === check);

// Folds results into problems: an unexpected failure, or an expected one that now passes (its entry must go).
function judge(results) {
  const problems = [];
  for (const r of results) {
    const expected = expectedFor(r.harness, r.capability, r.control, r.check);
    if (!r.ok && !expected) problems.push(`(${r.check}) ${r.message}`);
    if (r.ok && expected) problems.push(`(${r.check}) ${r.harness} ${r.capability} → ${r.control} now passes; remove its EXPECTED_FAILURES entry`);
  }
  return problems;
}

// A UI over the in-process bus with every harness's session registered and runner-owned, and a recording runner client.
async function ownedUi(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const cfg = loadConfig(peerEnv(fake, { peer: "operator", AI_COLLAB_PEERS: ["operator", ...Object.keys(SESSION_IDS)].join(",") }));
  const calls = [];
  const runner = () => new Proxy({}, { get: (_, method) => async (...args) => {
    calls.push([method, ...args]);
    if (method === "interrupt") return { status: 202, body: {} };
    if (method === "setMode") return { status: 200, body: { status: "changed", permissionMode: String(args[1]) } };
    if (method === "compact") return { status: 200, body: { status: "succeeded", detail: "compacted" } };
    return { status: 200, body: { status: "ok", model: args[1] } };
  } });
  const ui = createUi({ cfg, runner });
  t.after(() => ui.close());
  const addresses = {};
  for (const [harness, sessionId] of Object.entries(SESSION_IDS)) {
    const label = sessionLabel(sessionId);
    const address = `${harness}#${label}`;
    addresses[harness] = address;
    writeState(join(cfg.stateDir, cfg.project, "registry", address + ".json"), { id: address, sessionId, cwd: "/tmp", harness, seenAt: Date.now() });
    writeOwned(cfg, { label, address, harness, status: "idle", model: "opus", permissionMode: "auto", place: "folder" });
  }
  const post = (action, body) => ui.handle(new Request(`${ORIGIN}/api/${action}`, {
    method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), action);
  return { ui, calls, addresses, post };
}

// Which harnesses the server offers the header model picker to: the snapshot's agent.modelControl.
async function modelPickers(t) {
  const { ui, addresses } = await ownedUi(t);
  const out = {};
  for (const [harness, address] of Object.entries(addresses)) {
    const view = await firstUpdate(ui.events(new Request(`${ORIGIN}/api/events?session=${encodeURIComponent(address)}`)), "state");
    out[harness] = Boolean(view.agents.find((agent) => agent.id === address)?.modelControl);
  }
  return out;
}

const adapters = await harnessAdapters();
const pickers = await modelPickers({ after });

test("every harness adapter in runner/adapters has a handle builder here", () => {
  const missing = adapters.filter((a) => !HANDLES[a.harness]).map((a) => `${a.file} (${a.harness})`);
  assert.deepEqual(missing, [], "add a HANDLES builder in test/ui-capabilities.test.mjs for " + missing.join(", "));
});

test("every map entry names a capability in runner/types.d.ts and every expected failure names a mapped control", () => {
  const types = readFileSync(fileURLToPath(new URL("../runner/types.d.ts", import.meta.url)), "utf8");
  for (const capability of UI_CAPABILITIES) assert.match(types, new RegExp(`\\b${capability.name}\\??[(:]`), capability.name);
  for (const e of EXPECTED_FAILURES) {
    const control = UI_CAPABILITIES.find((c) => c.name === e.capability)?.controls.find((c) => c.id === e.control);
    assert.ok(control, `${e.capability} → ${e.control} is not in UI_CAPABILITIES`);
    assert.ok(e.reason && e.followUp, `${e.harness} ${e.control} needs a reason and a follow-up`);
  }
});

for (const { harness, capabilities } of adapters.filter((a) => HANDLES[a.harness])) {
  test(`${harness}: (a) a capability the handle has is offered by every mapped control; (b) an offered control has its capability`, async (t) => {
    const { handle } = await HANDLES[harness]();
    t.after(() => handle.close?.().catch(() => {}));
    const context = { modelPicker: pickers };
    const results = [];
    for (const capability of UI_CAPABILITIES) {
      for (const control of capability.controls) {
        const base = { harness, capability: capability.name, control: control.id };
        const name = `${harness}: ${capability.name} → ${control.label} (${control.id})`;
        if ("modeList" in control.offer) {
          const ui = RUNNER_PERMISSION_MODES[harness] ?? [];
          const missing = capabilities.permissionModes.filter((mode) => !ui.includes(mode));
          const extra = ui.filter((mode) => !capabilities.permissionModes.includes(mode));
          results.push({ ...base, check: "a", ok: !missing.length, message: `${name}: the adapter allows ${missing.join(", ")} but the UI does not offer it` });
          results.push({ ...base, check: "b", ok: !extra.length, message: `${name}: the UI offers ${extra.join(", ")} but the adapter refuses it` });
          continue;
        }
        const shown = offered(control, harness, context);
        if (shown === undefined) { t.diagnostic(`${name}: its UI code is not on this branch; skipped`); continue; }
        const present = capability.name === "places" ? (capabilities.places ?? []).includes("openshell") : has(capability, handle, capabilities);
        if (present) results.push({ ...base, check: "a", ok: shown, message: `${name}: the ${harness} adapter has ${capability.name} but the control refuses it` });
        if (shown && !present && !control.fallback) results.push({ ...base, check: "b", ok: false, message: `${name}: the control is offered but the ${harness} adapter lacks ${capability.name}` });
        if (shown && present && "bus" in control.route && BUS_REACHES[capability.name]) {
          results.push({ ...base, check: "c", ok: BUS_REACHES[capability.name](), message: `${name}: the runner never hands ${capability.name} to the adapter` });
        }
      }
    }
    t.diagnostic(`${results.length} checks, ${results.filter((r) => !r.ok).length} failing (expected or not)`);
    const problems = judge(results);
    assert.deepEqual(problems, [], problems.join("\n"));
  });
}

test("(c) each offered control's server action reaches the runner method for a runner-owned session", async (t) => {
  const { calls, addresses, post } = await ownedUi(t);
  const context = { modelPicker: pickers };
  const results = [];
  for (const capability of UI_CAPABILITIES) {
    for (const control of capability.controls.filter((c) => "runner" in c.route)) {
      for (const harness of Object.keys(SESSION_IDS)) {
        if (offered(control, harness, context) !== true) continue;
        const target = addresses[harness];
        calls.length = 0;
        const response = await post(control.route.action, { ...control.route.body, target });
        const reached = calls.some(([method, address]) => method === control.route.runner && address === target);
        const answer = await response.text();
        results.push({ harness, capability: capability.name, control: control.id, check: "c", ok: reached,
          message: `${harness}: ${control.label} (${control.route.action}) never reached runner ${control.route.runner}; the UI answered ${response.status} ${answer.slice(0, 200)}` });
      }
    }
  }
  t.diagnostic(`${results.length} wiring checks, ${results.filter((r) => !r.ok).length} failing (expected or not)`);
  const problems = judge(results);
  assert.deepEqual(problems, [], problems.join("\n"));
});
