import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { runCli } from "../lib/cli.ts";
import { sessionLabel } from "../lib/config.ts";
import { writeOwned } from "../lib/sessions/registry.ts";
import { tempDir } from "./helpers/tmp.mjs";

const UUID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const LABEL = sessionLabel(UUID);
const ADDRESS = `opencode#${LABEL}`;

// A fake runner control socket: records each request and answers with the reply set next.
async function fakeRunner() {
  const socket = path.join(tempDir({ after }, "cli-interrupt-sock-"), "runner.sock");
  const seen = [];
  let reply = { status: 202, body: { status: "interrupting" } };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      seen.push([req.method, req.url]);
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  after(() => new Promise((resolve) => server.close(resolve)));
  return { socket, seen, setReply: (r) => { reply = r; } };
}

// The CLI env for the demo project in an isolated state dir; the bus URL is a dummy, interrupt never posts to it.
function cliEnv(socket) {
  const stateDir = tempDir({ after }, "cli-interrupt-state-");
  return {
    env: {
      PATH: process.env.PATH,
      HOME: os.tmpdir(),
      AI_COLLAB_URL: "http://127.0.0.1:9",
      AI_COLLAB_PROJECT: "demo",
      AI_COLLAB_PEER: "operator",
      AI_COLLAB_PEERS: "operator",
      AI_COLLAB_STATE_DIR: stateDir,
      AI_COLLAB_RUNNER_SOCKET: socket,
    },
    cfg: { stateDir, project: "demo", peer: "operator", peers: [] },
  };
}

const io = (env) => {
  const out = [], err = [];
  return { env, out, err, stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } };
};

test("interrupt posts to the runner for a runner-owned session and reports success", async () => {
  const runner = await fakeRunner();
  const { env, cfg } = cliEnv(runner.socket);
  writeOwned(cfg, { label: LABEL, address: ADDRESS, status: "running", harness: "opencode" });
  const r = io(env);
  assert.equal(await runCli(["interrupt", ADDRESS], r), 0);
  assert.deepEqual(r.out, ["succeeded\tThe runner interrupted the turn.\n"]);
  assert.deepEqual(r.err, []);
  assert.deepEqual(runner.seen, [["POST", `/v1/sessions/opencode/${LABEL}/interrupt`]]);
});

test("a runner refusal prints its error and exits 1", async () => {
  const runner = await fakeRunner();
  runner.setReply({ status: 409, body: { error: "no turn is running" } });
  const { env, cfg } = cliEnv(runner.socket);
  writeOwned(cfg, { label: LABEL, address: ADDRESS, status: "running", harness: "opencode" });
  const r = io(env);
  assert.equal(await runCli(["interrupt", ADDRESS], r), 1);
  assert.deepEqual(r.out, ["failed\tno turn is running\n"]);
});

test("a runner that is not listening prints unavailable and exits 1", async () => {
  const { env, cfg } = cliEnv(path.join(tempDir({ after }, "cli-interrupt-dead-"), "runner.sock"));
  writeOwned(cfg, { label: LABEL, address: ADDRESS, status: "running", harness: "opencode" });
  const r = io(env);
  assert.equal(await runCli(["interrupt", ADDRESS], r), 1);
  assert.deepEqual(r.out, ["failed\tThe session runner is unavailable\n"]);
});

test("an ended owned record is not routed to the runner; the registry path answers unknown session", async () => {
  const runner = await fakeRunner();
  const { env, cfg } = cliEnv(runner.socket);
  writeOwned(cfg, { label: LABEL, address: ADDRESS, status: "ended", harness: "opencode" });
  const r = io(env);
  assert.equal(await runCli(["interrupt", ADDRESS], r), 1);
  assert.match(r.err.join(""), /unknown session/);
  assert.deepEqual(runner.seen, [], "the runner takes no interrupt for an ended session");
});
