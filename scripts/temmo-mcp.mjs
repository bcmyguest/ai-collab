#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
import { readFileSync } from "node:fs";
import { serveMcp } from "../lib/surfaces/render-mcp.ts";
import { toolWorkers } from "../lib/surfaces/mcp-reload.ts";
import { INSTRUCTIONS } from "../lib/surfaces/instructions.ts";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const host = process.argv[2] || "";
// The tools run in a worker; a deploy that replaces the plugin copy restarts it and the session gets the new list.
let mcp;
const workers = toolWorkers({
  script: new URL("./temmo-mcp-tools.mjs", import.meta.url),
  args: [host],
  watch: new URL("../package.json", import.meta.url),
  onToolsChanged: () => mcp?.toolsChanged(),
});
mcp = serveMcp({
  name: "temmo",
  version: VERSION,
  instructions: INSTRUCTIONS,
  listChanged: true,
  listTools: () => workers.listTools(),
  callTool: (name, args, signal) => workers.callTool(name, args, signal),
});
// A top-level await would hold module evaluation for the whole session.
// oxlint-disable-next-line unicorn/prefer-top-level-await
void mcp.closed.then(() => workers.stop());
