// pi 1.7 or later is required: the version check, its install command, and where it applies (adapter, setup).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { checkPi, PI_INSTALL, piVersionProblem } from "../lib/pi.ts";
import { createPiAdapter } from "../runner/adapters/pi.ts";
import { setup } from "../lib/setup.ts";
import { tempDir } from "./helpers/tmp.mjs";

const INSTALL = "npm i -g @earendil-works/pi-coding-agent@^1.7";

// A pi stand-in that prints version and exits.
function oldPi(version) {
  const dir = tempDir({ after }, "ai-collab-pi-version-");
  const bin = path.join(dir, "pi");
  writeFileSync(bin, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return { dir, bin };
}

test("the install command is the exact one the operator chose", () => {
  assert.equal(PI_INSTALL, INSTALL);
});

test("piVersionProblem accepts 1.7 and later and refuses older or unknown versions with the install command", () => {
  for (const ok of ["1.7.0", "1.7.0\n", "pi 1.8.2", "2.0.0", "1.10.0"]) assert.equal(piVersionProblem(ok), "", ok);
  assert.equal(piVersionProblem("0.73.1"), `pi 0.73.1 is older than 1.7; install pi 1.7 or later: ${INSTALL}`);
  assert.equal(piVersionProblem("1.6.9"), `pi 1.6.9 is older than 1.7; install pi 1.7 or later: ${INSTALL}`);
  assert.equal(piVersionProblem(""), `pi did not report a version; install pi 1.7 or later: ${INSTALL}`);
});

test("checkPi refuses a missing binary and an older pi", async () => {
  assert.equal(await checkPi(""), `pi is not installed (no pi on PATH); install pi 1.7 or later: ${INSTALL}`);
  assert.equal(await checkPi(oldPi("0.73.1").bin), `pi 0.73.1 is older than 1.7; install pi 1.7 or later: ${INSTALL}`);
  assert.equal(await checkPi(oldPi("1.7.0").bin), "");
});

test("the adapter reports an older pi as unavailable and refuses to start it", async () => {
  const { dir, bin } = oldPi("0.73.1");
  const adapter = createPiAdapter({ env: { PATH: process.env.PATH }, stateDir: dir, bin });
  const want = `pi 0.73.1 is older than 1.7; install pi 1.7 or later: ${INSTALL}`;
  assert.deepEqual(await adapter.available(), { ok: false, detail: want });
  const ctx = { emit: () => {}, log: () => {}, signal: new AbortController().signal };
  await assert.rejects(adapter.open({ project: "demo", cwd: dir, permissionMode: "supervised", place: "folder", env: { PATH: process.env.PATH } }, ctx), { message: want });
});

function setupHarness(bins, version) {
  const home = tempDir({ after }, "ai-collab-setup-pi-");
  let text = "";
  const run = (cmd) => ({ code: 0, stdout: cmd === "pi" ? `${version}\n` : "", stderr: "" });
  const which = (bin) => (bins.includes(bin) ? `/bin/${bin}` : "");
  return { opts: { env: { HOME: home, PATH: "/bin" }, home, out: { write: (s) => { text += s; } }, run, which }, text: () => text };
}

test("setup checks pi's version and installs nothing", async () => {
  const old = setupHarness(["pi"], "0.73.1");
  assert.equal(await setup(["--no-ui", "--agent", "pi"], old.opts), 0);
  assert.match(old.text(), new RegExp(`pi: pi 0\\.73\\.1 is older than 1\\.7; install pi 1\\.7 or later: ${INSTALL.replace(/[.^@/]/g, "\\$&")}`));
  const missing = setupHarness([], "");
  assert.equal(await setup(["--no-ui", "--agent", "pi"], missing.opts), 0);
  assert.ok(missing.text().includes(`pi: pi is not installed (no pi on PATH); install pi 1.7 or later: ${INSTALL}`));
  const current = setupHarness(["pi"], "1.7.0");
  assert.equal(await setup(["--no-ui", "--agent", "pi"], current.opts), 0);
  assert.match(current.text(), /pi: nothing to install; the runner loads the ai-collab extension with -e and pi's built-in MCP serves the tools/);
});
