// The Concurrency limits form: Save sends the draft through the real PUT /api/concurrency handler, and a refusal shows
// each rejected value beside its field while defaults.json stays as it was.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import swc from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const require = createRequire(import.meta.url);
await swc.loadBindings();
const { code } = await swc.transform(readFileSync(new URL("../web/app/concurrency.tsx", import.meta.url), "utf8"), {
  jsc: { parser: { syntax: "typescript", tsx: true }, transform: { react: { runtime: "automatic" } } },
  module: { type: "commonjs" },
});
const exports = {};
new Function("require", "exports", code)(require, exports);
const { ConcurrencyBody, ConcurrencyFormBody, concurrencyOf, draftOf, saveConcurrency } = exports;

const origin = "https://ui.example.test";
const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };

// fetch for the form: each call goes to the UI server's concurrency handler as a signed-in, same-origin browser request.
async function server(t) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const config = tempDir(t, "temmo-concurrency-form-");
  const env = peerEnv(fake, { peer: "operator", XDG_CONFIG_HOME: config });
  const dir = join(config, "temmo");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "defaults.json"), JSON.stringify({ url: fake.url, concurrency: { lanes: 4 } }));
  const ui = createUi({ cfg: loadConfig(env), allowedOrigin: origin, env, auth });
  t.after(() => ui.close());
  const request = (url, init) => ui.concurrency(new Request(origin + url, { ...init, headers: { ...init.headers, origin, "x-test-login": "op" } }));
  return { request, dir, read: () => readFileSync(join(dir, "defaults.json"), "utf8") };
}

const renderForm = (props) => renderToStaticMarkup(createElement(ConcurrencyFormBody, { setDraft() {}, busy: false, file: "/home/op/.config/temmo/defaults.json", submit() {}, cancel() {}, refused: null, ...props }));

test("the draft maps empty fields to defaults or no cap, and drops blank start rows", () => {
  const draft = draftOf({ factoryRuns: 1, teamRuns: null, lanes: 3, starts: { claude: 2 } });
  assert.deepEqual(draft, { factoryRuns: 1, teamRuns: null, lanes: 3, starts: [{ label: "claude", limit: 2 }] });
  assert.deepEqual(concurrencyOf({ factoryRuns: null, teamRuns: null, lanes: 5, starts: [{ label: " codex ", limit: 2 }, { label: "", limit: null }] }),
    { teamRuns: null, lanes: 5, starts: { codex: 2 } });
  assert.deepEqual(concurrencyOf({ factoryRuns: 2, teamRuns: 6, lanes: null, starts: [] }), { teamRuns: 6, factoryRuns: 2 });
});

test("Save writes defaults.json through the server and returns the new limits and the backup", async (t) => {
  const { request, dir, read } = await server(t);
  const result = await saveConcurrency({ factoryRuns: 2, teamRuns: 3, lanes: 5, starts: [{ label: "claude:claude-opus-5-5", limit: 2 }] }, request);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.view.limits, { factoryRuns: 2, teamRuns: 3, lanes: 5, starts: { "claude:claude-opus-5-5": 2 } });
  assert.deepEqual(JSON.parse(read()).concurrency, { factoryRuns: 2, teamRuns: 3, lanes: 5, starts: { "claude:claude-opus-5-5": 2 } });
  const backups = readdirSync(dir).filter((name) => name.startsWith("defaults.json.bak-"));
  assert.equal(result.backup, join(dir, backups[0]));
  assert.deepEqual(JSON.parse(readFileSync(result.backup, "utf8")).concurrency, { lanes: 4 });
});

test("a rejected Save leaves defaults.json alone and the form shows each rejected value", async (t) => {
  const { request, dir, read } = await server(t);
  const before = read();
  const draft = { factoryRuns: 2, teamRuns: null, lanes: 3, starts: [{ label: "nope:x", limit: 2 }, { label: "claude", limit: null }] };
  const result = await saveConcurrency(draft, request);
  assert.equal(result.ok, false);
  assert.match(result.error, /defaults\.json was not changed/);
  assert.deepEqual(result.problems, ['concurrency.starts "nope:x" is not a harness or harness:model', 'concurrency.starts "claude" must be a whole number from 1 to 32']);
  assert.equal(read(), before);
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("defaults.json.bak-")), []);

  const html = renderForm({ draft, refused: { error: result.error, problems: result.problems } });
  assert.match(html, /role="alert" aria-label="Not saved"/);
  assert.match(html, /Not saved, defaults.json is unchanged\. Fix these values:/);
  assert.match(html, /value="nope:x".*?<p class="break-words text-xs text-destructive">concurrency.starts &quot;nope:x&quot; is not a harness or harness:model<\/p>/s);
  assert.match(html, /value="claude".*?concurrency.starts &quot;claude&quot; must be a whole number from 1 to 32/s);
  assert.equal((html.match(/data-slot="field"[^>]*data-invalid=""/g) ?? []).length, 2, "both start rows are marked invalid");
});

test("a field-level refusal marks that field, and a server that does not answer says so", async () => {
  const html = renderForm({ draft: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: [] }, refused: { error: "x", problems: ["concurrency.lanes must be a whole number from 1 to 8"] } });
  assert.match(html, /data-invalid=""><label[^>]*>Feature lanes per factory run<\/label>.*?concurrency.lanes must be a whole number from 1 to 8/s);
  const down = await saveConcurrency({ factoryRuns: 1, teamRuns: null, lanes: 3, starts: [] }, async () => { throw new Error("offline"); });
  assert.deepEqual(down, { ok: false, error: "the UI server did not answer", problems: [] });
  const offline = renderForm({ draft: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: [] }, refused: { error: down.error, problems: [] } });
  assert.match(offline, /Not saved, defaults.json is unchanged\. the UI server did not answer/);
});

test("the form labels every control, and the sheet offers Edit limits only with an editor", () => {
  const html = renderForm({ draft: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: [{ label: "claude", limit: 2 }] } });
  for (const label of ["Factory runs at once", "Team runs at once, per project", "Feature lanes per factory run", "Harness or model, row 1"]) assert.match(html, new RegExp(">" + label + "</label>"));
  assert.match(html, /aria-label="Increase live sessions, row 1"/);
  assert.match(html, /placeholder="No limit"/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Save limits<\/button>/);
  const view = { file: "/f", exists: true, set: [], notApplied: [], limits: { factoryRuns: 1, teamRuns: null, lanes: 3, starts: {} }, fallbacks: [], spawn: { children: 4, depth: 2 }, problems: [] };
  assert.match(renderToStaticMarkup(createElement(ConcurrencyBody, { loaded: { status: "ready", view }, edit() {} })), />Edit limits<\/button>/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(ConcurrencyBody, { loaded: { status: "ready", view } })), /Edit limits/);
});
