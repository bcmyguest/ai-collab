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
    // The sandbox's node loads libatomic from LD_LIBRARY_PATH; without it a spawned hook exits before it reads stdin.
    ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}),
    ...extra,
  };
}
