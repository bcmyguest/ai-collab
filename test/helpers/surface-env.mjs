import { after } from "node:test";
import os from "node:os";
import { tempDir } from "./tmp.mjs";

/** Environment for a server that only lists tools: no network, empty state dir, no OpenShell. */
export function quietEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: os.tmpdir(),
    TEMMO_PROJECT: "golden",
    TEMMO_PEER: "alice",
    TEMMO_URL: "http://127.0.0.1:9",
    TEMMO_STATE_DIR: tempDir({ after }, "temmo-golden-"),
    ...extra,
  };
}
