// PUT /api/concurrency: a validated, backed-up, atomic write of only the "concurrency" key of defaults.json, for the operator.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writeConcurrency } from "../lib/concurrency.ts";
import { loadConfig } from "../lib/config.ts";
import { createUi } from "../web/server/ui.ts";
import { peerEnv } from "./helpers/env.mjs";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const origin = "https://ui.example.test";
const auth = { user: (request) => (request.headers.has("x-test-login") ? { login: request.headers.get("x-test-login") } : null) };
const BEFORE = { url: "http://127.0.0.1:8794", fallbacks: ["claude:claude-haiku-5-5"], concurrency: { lanes: 4 } };

function put(body, { login = "op", sameOrigin = true, contentType = "application/json" } = {}) {
  return new Request(origin + "/api/concurrency", {
    method: "PUT",
    headers: { ...(login ? { "x-test-login": login } : {}), ...(sameOrigin ? { origin } : {}), "content-type": contentType },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function setup(t, { defaults = BEFORE, hosted = false } = {}) {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const config = tempDir(t, "temmo-concurrency-write-");
  const env = peerEnv(fake, { peer: "operator", XDG_CONFIG_HOME: config });
  const dir = join(config, "temmo");
  const file = join(dir, "defaults.json");
  mkdirSync(dir, { recursive: true });
  if (defaults !== null) writeFileSync(file, typeof defaults === "string" ? defaults : JSON.stringify(defaults, null, 2) + "\n");
  const ui = createUi({ cfg: loadConfig(env), allowedOrigin: origin, env, auth, hosted });
  t.after(() => ui.close());
  const backups = () => readdirSync(dir).filter((name) => name.startsWith("defaults.json.bak-"));
  return { ui, env, dir, file, backups, read: () => readFileSync(file, "utf8") };
}

test("a valid write replaces only concurrency, and the old file is kept as a backup", async (t) => {
  const { ui, dir, file, backups, read } = await setup(t);
  const before = read();
  const response = await ui.concurrency(put({ concurrency: { factoryRuns: 2, teamRuns: null, starts: { claude: 3, "claude:claude-opus-5-5": 2 } } }));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  const after = JSON.parse(read());
  assert.deepEqual(after, { ...BEFORE, concurrency: { factoryRuns: 2, teamRuns: null, starts: { claude: 3, "claude:claude-opus-5-5": 2 } } });
  assert.equal(backups().length, 1);
  assert.match(backups()[0], /^defaults\.json\.bak-\d+$/);
  assert.equal(readFileSync(join(dir, backups()[0]), "utf8"), before, "the backup holds the file as it was");
  assert.equal(body.backup, join(dir, backups()[0]));
  assert.deepEqual(body.limits, { factoryRuns: 2, teamRuns: null, lanes: 3, starts: { claude: 3, "claude:claude-opus-5-5": 2 } });
  assert.ok(!readdirSync(dir).some((name) => name.endsWith(".tmp") || name.endsWith(".lock")), "no temp or lock file left");
  assert.equal(file, body.file);
});

test("an invalid write changes nothing, makes no backup and names each bad value", async (t) => {
  const { ui, backups, read } = await setup(t);
  const before = read();
  for (const concurrency of [{ lanes: 0 }, { starts: { "nope:x": 1 } }, { factoryRuns: 2, lanes: 9 }, { extra: 1 }, "many", null]) {
    const response = await ui.concurrency(put({ concurrency }));
    const body = await response.json();
    assert.equal(response.status, 400, JSON.stringify(concurrency));
    assert.match(body.error, concurrency === null ? /concurrency must be an object/ : /defaults\.json was not changed/);
  }
  const lanes = await (await ui.concurrency(put({ concurrency: { factoryRuns: 2, lanes: 9 } }))).json();
  assert.deepEqual(lanes.problems, ["concurrency.lanes must be a whole number from 1 to 8"]);
  assert.equal(read(), before);
  assert.deepEqual(backups(), []);
});

test("a write without sign-in, from another origin, in hosted mode or not as JSON is refused", async (t) => {
  const { ui, backups, read } = await setup(t);
  const before = read();
  const valid = { concurrency: { lanes: 2 } };
  assert.equal((await ui.concurrency(put(valid, { login: null }))).status, 401);
  assert.equal((await ui.concurrency(put(valid, { sameOrigin: false }))).status, 403);
  assert.equal((await ui.concurrency(put("lanes=2", { contentType: "text/plain" }))).status, 415);
  assert.equal((await ui.concurrency(new Request(origin + "/api/concurrency", { method: "DELETE", headers: { "x-test-login": "op", origin } }))).status, 405);
  const hosted = await setup(t, { hosted: true });
  assert.equal((await hosted.ui.concurrency(put(valid))).status, 403);
  assert.equal(hosted.read(), before);
  assert.equal(read(), before);
  assert.deepEqual([...backups(), ...hosted.backups()], []);
  assert.equal((await ui.concurrency(new Request(origin + "/api/concurrency", { headers: {} }))).status, 401, "reads need sign-in too");
});

test("a defaults.json that is not a JSON object is left alone", async (t) => {
  const { ui, backups, read } = await setup(t, { defaults: "{ not json" });
  const response = await ui.concurrency(put({ concurrency: { lanes: 2 } }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /not a JSON object; fix it by hand first/);
  assert.equal(read(), "{ not json");
  assert.deepEqual(backups(), []);
});

test("a missing defaults.json is created with only the concurrency key, and needs no backup", async (t) => {
  const { ui, file, backups } = await setup(t, { defaults: null });
  const response = await ui.concurrency(put({ concurrency: { teamRuns: 4 } }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).backup, null);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { concurrency: { teamRuns: 4 } });
  assert.deepEqual(backups(), []);
});

test("two writes in the same second keep both backups", (t) => {
  const config = tempDir(t, "temmo-concurrency-bak-");
  const env = { HOME: config, XDG_CONFIG_HOME: config };
  const file = join(config, "temmo", "defaults.json");
  mkdirSync(join(config, "temmo"), { recursive: true });
  writeFileSync(file, JSON.stringify({ concurrency: { lanes: 2 } }));
  const first = writeConcurrency({ lanes: 3 }, env, 1_800_000_000_000);
  const second = writeConcurrency({ lanes: 4 }, env, 1_800_000_000_400);
  assert.equal(first.backup, file + ".bak-1800000000");
  assert.equal(second.backup, file + ".bak-1800000000-1");
  assert.deepEqual(JSON.parse(readFileSync(first.backup, "utf8")), { concurrency: { lanes: 2 } });
  assert.deepEqual(JSON.parse(readFileSync(second.backup, "utf8")), { concurrency: { lanes: 3 } });
  assert.ok(existsSync(file));
});
