import { after } from "node:test";
import os from "node:os";
import { tempDir } from "./tmp.mjs";

/** Environment for a peer talking to the fake server, with an isolated state dir. */
export function peerEnv(fake, { peer = "alice", stateDir, ...extra } = {}) {
  return {
    PATH: process.env.PATH,
    HOME: os.tmpdir(),
    TEMMO_URL: fake.url,
    TEMMO_PROJECT: "demo",
    TEMMO_PEER: peer,
    TEMMO_PEERS: "alice,bob,carol",
    TEMMO_STATE_DIR: stateDir || tempDir({ after }, "temmo-state-"),
    TEMMO_TIMEOUT_MS: "2000",
    ...extra,
  };
}
