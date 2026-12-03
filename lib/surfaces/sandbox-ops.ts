// MCP tools for sandbox change proposals (lib/sandbox-proposal.ts); listed everywhere, since the proposal and its
// outcome travel on the bus: an agent inside an OpenShell sandbox can propose and read the decision without host access.
import { PROPOSAL_ID, proposeSandboxChange, waitForChangeResult } from "../sandbox-proposal.ts";
import { IDENTITY, WAIT } from "./schema.ts";
import { passJs } from "./types.ts";
import type { Op } from "./ops.ts";

const HOSTS = { type: "array", maxItems: 20, items: { type: "string" }, description: "host[:port] entries (egress the personal policy rule adds or drops)." };
const TOOLS = { type: "array", maxItems: 20, items: { type: "string", pattern: "^[a-z0-9][a-z0-9._+-]{0,63}$" }, description: "Host binaries to copy into every sandbox's tools/bin; each must exist on the host PATH when the operator approves." };

export const SANDBOX_OPS: Op[] = [
  {
    name: "propose_sandbox_change",
    description: "Ask the operator to change the shared OpenShell sandbox config: egress hosts (host[:port]) and tools copied into sandboxes. The operator gets an approval card; only their approval (phone UI or ai-collab sandbox approve) writes ~/.config/ai-collab/sandbox-hosts.json and sandbox-tools.json and re-applies the change to live sandboxes. Returns a proposal id at once; call sandbox_change_result with it for the outcome. You cannot approve your own proposal.",
    inputSchema: {
      type: "object", required: ["reason", "session"], additionalProperties: false,
      properties: {
        add_hosts: HOSTS, remove_hosts: HOSTS, add_tools: TOOLS, remove_tools: TOOLS,
        reason: { type: "string", minLength: 1, maxLength: 500, description: "One line telling the operator why this change is needed." },
        session: IDENTITY,
      },
    },
    surfaces: ["mcp"],
    needsSession: true,
    handler: (args, { cfg, env, host }) => proposeSandboxChange(cfg, passJs({
      add_hosts: args.add_hosts, remove_hosts: args.remove_hosts, add_tools: args.add_tools, remove_tools: args.remove_tools, reason: args.reason,
    }), { env, harness: host }),
  },
  {
    name: "sandbox_change_result",
    description: "Wait for the operator's decision on a propose_sandbox_change proposal: status pending, applied, denied, skipped or failed (failed carries why). An applied change is already written and re-applied to live sandboxes; new sandboxes get it at their next create.",
    inputSchema: {
      type: "object", required: ["id"], additionalProperties: false,
      properties: { id: { type: "string", pattern: PROPOSAL_ID.source }, wait_seconds: WAIT },
    },
    surfaces: ["mcp"],
    handler: (args, { cfg, signal }) => waitForChangeResult(cfg, passJs(args.id), passJs({ seconds: args.wait_seconds ?? 25, signal })),
  },
];
