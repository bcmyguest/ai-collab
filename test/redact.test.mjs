import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { peerEnv } from "./helpers/env.mjs";
import { tempDir } from "./helpers/tmp.mjs";
import { loadConfig } from "../lib/config.ts";
import { sendMessage } from "../lib/messaging.ts";
import { MIN_SECRET_LENGTH, REDACTED, redactSecrets, redactingLog, secretSeeds } from "../lib/redact.ts";

const TOKEN = "tk_seeded_bus_token_0123456789";
const ENV_SECRET = "sk-seeded-env-secret-abcdef";

test("a seeded value is masked with the placeholder wherever it occurs", () => {
  assert.equal(redactSecrets(`a ${TOKEN} b ${TOKEN}`, [TOKEN]), `a ${REDACTED} b ${REDACTED}`);
});

test("text without a seeded value passes unchanged", () => {
  const text = "plain log line with no secret\nsecond line";
  assert.equal(redactSecrets(text, [TOKEN, ENV_SECRET]), text);
});

test("empty, blank and too-short seeds are ignored", () => {
  const text = "ab cd   xyz";
  assert.equal(redactSecrets(text, ["", "   ", "ab", "cd", "xyz"]), text);
  assert.ok(MIN_SECRET_LENGTH >= 8);
  assert.deepEqual(secretSeeds({ MY_API_KEY: "short" }, [], [""]), []);
});

test("secretSeeds takes secret-named env values and the token file, and skips other env and missing files", (t) => {
  const dir = tempDir(t, "redact-");
  const file = path.join(dir, "bus-token");
  writeFileSync(file, `${TOKEN}\n`);
  const seeds = secretSeeds({ MY_API_KEY: ENV_SECRET, HOME: "/home/someone/long/path" }, [file, path.join(dir, "missing")]);
  assert.ok(seeds.includes(TOKEN));
  assert.ok(seeds.includes(ENV_SECRET));
  assert.ok(!seeds.includes("/home/someone/long/path"));
});

test("a runner log line carrying a seeded token is written masked", () => {
  const lines = [];
  const log = redactingLog((line) => lines.push(line), () => [TOKEN]);
  log(`claude: posted with ${TOKEN}`);
  log("claude: nothing to hide");
  assert.deepEqual(lines, [`claude: posted with ${REDACTED}`, "claude: nothing to hide"]);
});

test("a file-path variable named like a secret is not a seed", () => {
  const seeds = secretSeeds({
    TEMMO_PG_PASSWORD_FILE: "/run/secrets/temmo-pg-password-file",
    TEMMO_TOKEN_PATH: "/home/someone/.config/temmo/bus-token-path",
    TEMMO_KEY_DIR: "/home/someone/.config/temmo/keys-directory",
  }, [], []);
  assert.deepEqual(seeds, []);
});

test("the bus token from the config is masked in a sent body", { timeout: 10000 }, async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const env = peerEnv(fake, { peer: "alice", TEMMO_PEERS: "alice,bob", TEMMO_TOKEN: TOKEN });
  const bob = loadConfig(env);
  await sendMessage(bob, "alice", `token is ${TOKEN} do not share`);
  const posted = fake.state.publishes.map((p) => p.message);
  assert.ok(posted.some((m) => m.includes(REDACTED)), "the body should carry the placeholder");
  assert.ok(posted.every((m) => !m.includes(TOKEN)), "the bus token must not reach the bus");
});

test("a bus message body carrying a seeded env secret is posted masked", { timeout: 10000 }, async (t) => {
  const fake = await startFakeNtfy();
  t.after(() => fake.close());
  const prior = process.env.TEMMO_TEST_API_KEY;
  process.env.TEMMO_TEST_API_KEY = ENV_SECRET;
  t.after(() => { if (prior === undefined) delete process.env.TEMMO_TEST_API_KEY; else process.env.TEMMO_TEST_API_KEY = prior; });
  const env = peerEnv(fake, { peer: "alice", TEMMO_PEERS: "alice,bob" });
  const alice = loadConfig(env);
  const bob = loadConfig(peerEnv(fake, { peer: "bob", TEMMO_PEERS: env.TEMMO_PEERS, TEMMO_STATE_DIR: alice.stateDir }));
  await sendMessage(bob, "alice", `deploy with ${ENV_SECRET} now`);
  const posted = fake.state.publishes.map((p) => p.message);
  assert.ok(posted.some((m) => m.includes(REDACTED)), "the body should carry the placeholder");
  assert.ok(posted.every((m) => !m.includes(ENV_SECRET)), "the raw secret must not reach the bus");
});
