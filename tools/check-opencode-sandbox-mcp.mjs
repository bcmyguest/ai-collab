#!/usr/bin/env node
// Repo-only host check (not in the plugin copy, which has no runner/): the temmo MCP server loads in a project's OpenCode sandbox (aic-oc-<project>) and answers a tool call.
import { checkOpencodeSandboxMcp } from "../runner/opencode-sandbox-check.ts";

const project = process.argv[2];
if (!project) {
  console.error("usage: node tools/check-opencode-sandbox-mcp.mjs <project>");
  process.exit(2);
}
const result = await checkOpencodeSandboxMcp({ project, env: process.env });
console.log(result.sandbox);
for (const c of result.checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
process.exit(result.ok ? 0 : 1);
