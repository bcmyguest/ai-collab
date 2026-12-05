// Auto-deploy on a busy runner: it defers while turns run, then holds new turns, waits for the running ones, and restarts.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFER_MAX_MS, DRAIN_HOLD_MS, DRAIN_WAIT_MS, deploy } from "../lib/land-cli.ts";
import { restartNote } from "../lib/land.ts";
import { tempDir } from "./helpers/tmp.mjs";

const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const T0 = Date.parse("2026-12-05T15:06:00.000Z");
const MIN = 60_000;
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

// A host checkout last shipped at OLD; origin/main is at NEW. events records git pull, npm, systemd and hold calls in order.
function host(t) {
  const root = realpathSync(tempDir(t, "deploy-drain-"));
  const dir = join(root, "host");
  mkdirSync(join(dir, "lib"), { recursive: true });
  writeFileSync(join(dir, "lib", "workflows.ts"), 'export const DBOS_APP_VERSION = "temmo-1";\n');
  const env = { TEMMO_STATE_DIR: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), TEMMO_RUNNER_SOCKET: join(root, "no.sock") };
  mkdirSync(env.TEMMO_STATE_DIR, { recursive: true });
  writeFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), JSON.stringify({ at: new Date(T0 - 60 * MIN).toISOString(), status: "deployed", line: "deployed", deployed: OLD }));
  return { dir, env, head: OLD, last: () => JSON.parse(readFileSync(join(env.TEMMO_STATE_DIR, "deploy-last.json"), "utf8")) };
}

// One auto-deploy tick. turns(clock) lists the sessions in flight at that moment; wait advances the fake clock.
async function tick(h, { clock, turns, verify = 0, holdOk = true }) {
  const events = [];
  const run = async (file, argv) => {
    if (file === "git") {
      if (argv[0] === "symbolic-ref") return ok("main\n");
      if (argv[0] === "pull" && h.head !== NEW) { h.head = NEW; events.push("pull"); }
      if (argv[0] === "rev-parse") return ok(`${argv[1] === "HEAD" ? h.head : NEW}\n`);
      return ok();
    }
    if (file === "npm") events.push(`npm ${argv[0]}`);
    if (file === "systemd-run") events.push("restart bus+runner");
    if (file === "systemctl") events.push("restart ui");
    if (file === "/usr/bin/node") return { status: verify, stdout: "", stderr: "" };
    return ok();
  };
  let output = "";
  const published = [];
  const status = await deploy(["--if-moved"], {
    env: h.env, run, hostCheckout: h.dir, npm: ["npm"], nodePath: "/usr/bin/node",
    out: { write: (m) => { output += m; } }, err: { write: (m) => { output += m; } },
    publish: async (line) => { published.push(line); },
    inflight: async () => turns(clock.now),
    drain: {
      hold: async (_env, ttlMs) => { events.push(`hold ${ttlMs}`); return holdOk; },
      release: async () => { events.push("release"); },
    },
    now: () => clock.now,
    wait: async (ms) => { clock.now += ms; },
  });
  return { status, output, published, events: events.filter((e, i) => !(e.startsWith("hold") && events[i - 1] === e)) };
}

const busy = () => ["claude#a", "codex#b"];

test("a busy runner defers the deploy and says so, without building or restarting", async (t) => {
  const h = host(t);
  const clock = { now: T0 };
  const first = await tick(h, { clock, turns: busy });
  assert.equal(first.status, 0);
  assert.equal(first.output, "deferred: 2 turn(s) in flight (claude#a, codex#b) since 2026-12-05T15:06:00.000Z\n");
  assert.deepEqual(first.events, ["pull"]);
  assert.equal(h.last().status, "deferred");
  assert.equal(h.last().deferredSince, "2026-12-05T15:06:00.000Z");
  assert.equal(h.last().deployed, OLD);

  // Five minutes on, still busy: the clock keeps its start and the operator is not told again.
  clock.now += 5 * MIN;
  const second = await tick(h, { clock, turns: () => ["claude#a"] });
  assert.equal(second.output, "deferred: 1 turn(s) in flight (claude#a) since 2026-12-05T15:06:00.000Z\n");
  assert.deepEqual(second.published, []);
  assert.deepEqual(second.events, []);
});

test("past the deferral limit it builds, holds new turns, waits for the running ones, then restarts", async (t) => {
  const h = host(t);
  const clock = { now: T0 };
  await tick(h, { clock, turns: busy });
  clock.now = T0 + DEFER_MAX_MS;
  const drainStart = clock.now;
  // The turns in flight end two minutes into the drain; none starts, as the hold admits none.
  const result = await tick(h, { clock, turns: (now) => (now - drainStart < 2 * MIN ? busy() : []) });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.events, ["npm ci", "npm run", `hold ${DRAIN_HOLD_MS}`, "restart ui", "restart bus+runner"]);
  assert.equal(result.output, "deployed 111111111111..222222222222\n");
  assert.equal(h.last().status, "deployed");
  assert.equal(h.last().deployed, NEW);
  assert.equal(h.last().deferredSince, undefined);
  assert.equal(h.last().by, "auto-deploy");
  // The restarted runner names the restart.
  assert.equal(restartNote(h.last(), clock.now + 5000), "auto-deploy: restarted at 222222222222");
});

test("a drain that outlasts one tick keeps the hold and finishes on a later tick", async (t) => {
  const h = host(t);
  const clock = { now: T0 };
  await tick(h, { clock, turns: busy });
  clock.now = T0 + DEFER_MAX_MS;
  const long = clock.now + DRAIN_WAIT_MS + 7 * MIN;
  const turns = (now) => (now < long ? ["claude#long"] : []);
  const waiting = await tick(h, { clock, turns });
  assert.equal(waiting.output, "deferred: draining, 1 turn(s) in flight (claude#long) since 2026-12-05T15:06:00.000Z\n");
  assert.ok(!waiting.events.includes("release"), "the hold stays while the drain waits");
  assert.ok(!waiting.events.includes("restart bus+runner"));
  assert.equal(h.last().drainingSince, new Date(T0 + DEFER_MAX_MS).toISOString());
  assert.deepEqual(waiting.published, [waiting.output.trim()]);

  // Next tick: already draining, so it renews the hold before the build and restarts once the long turn ends.
  clock.now += 5 * MIN;
  const done = await tick(h, { clock, turns });
  assert.deepEqual(done.events, [`hold ${DRAIN_HOLD_MS}`, "npm ci", "npm run", "restart ui", "restart bus+runner"]);
  assert.equal(h.last().status, "deployed");
});

test("a deploy that fails after the drain lifts the hold", async (t) => {
  const h = host(t);
  const clock = { now: T0 };
  await tick(h, { clock, turns: busy });
  clock.now = T0 + DEFER_MAX_MS;
  const start = clock.now;
  const failed = await tick(h, { clock, verify: 1, turns: (now) => (now - start < MIN ? busy() : []) });
  assert.equal(failed.status, 1);
  assert.match(failed.output, /^failed: UI verify exited 1/);
  assert.equal(failed.events.at(-1), "release");
  assert.ok(!failed.events.includes("restart bus+runner"));
});

test("an idle runner deploys at once, without a hold", async (t) => {
  const h = host(t);
  const result = await tick(h, { clock: { now: T0 }, turns: () => [] });
  assert.deepEqual(result.events, ["pull", "npm ci", "npm run", "restart ui", "restart bus+runner"]);
});

test("an unmoved main prints its commit instead of nothing", async (t) => {
  const h = host(t);
  writeFileSync(join(h.env.TEMMO_STATE_DIR, "deploy-last.json"), JSON.stringify({ status: "deployed", line: "deployed", deployed: NEW }));
  const result = await tick(h, { clock: { now: T0 }, turns: busy });
  assert.equal(result.output, "unchanged: main at 222222222222\n");
});

test("restartNote names only a restart this boot follows", () => {
  const record = { status: "deployed", by: "auto-deploy", sha: NEW, restartAt: new Date(T0).toISOString() };
  assert.equal(restartNote(record, T0 + 3000), "auto-deploy: restarted at 222222222222");
  assert.equal(restartNote({ ...record, by: "deploy" }, T0 + 3000), "deploy: restarted at 222222222222");
  assert.equal(restartNote(record, T0 + 11 * MIN), null);
  assert.equal(restartNote(record, T0 - 1), null);
  assert.equal(restartNote({ ...record, status: "deferred" }, T0 + 3000), null);
  assert.equal(restartNote(null, T0), null);
});
