/** `ai-collab sandbox-hosts ...`: list, add or remove personal web hosts for OpenShell sandboxes. */
import {
  addSandboxHosts,
  formatHostSpec,
  readSandboxHosts,
  removeSandboxHosts,
  sandboxHostsPath,
} from "./sandbox-hosts.ts";

type Writer = { write: (chunk: string) => void };

const USAGE = `usage: ai-collab sandbox-hosts <list|add|remove> [host[:port]...]
  list                 print personal sandbox web hosts (from ~/.config/ai-collab/sandbox-hosts.json)
  add <host[:port]>... append hosts; regenerating sandbox policy never overwrites that file
  remove <host[:port]>...
                       drop hosts from the file
Hosts take effect on the next sandbox create, reuse, or deploy (policy set).`;

const HELP_FLAGS = ["--help", "-h"];

export function sandboxHostsCli(argv: string[], { env, out, err }: { env: NodeJS.ProcessEnv; out: Writer; err: Writer }): number {
  const [sub = "list", ...rest] = argv;
  if (sub === "help" || HELP_FLAGS.includes(sub) || rest.some((a) => HELP_FLAGS.includes(a))) {
    out.write(`${USAGE}\n`);
    return 0;
  }
  if (sub === "list") {
    if (rest.length) { err.write(`ai-collab: ${USAGE}\n`); return 1; }
    const hosts = readSandboxHosts(env);
    const file = sandboxHostsPath(env);
    if (!hosts.length) {
      out.write(`no personal sandbox hosts in ${file}\n`);
      return 0;
    }
    out.write(`${hosts.map(formatHostSpec).join("\n")}\n`);
    return 0;
  }
  if (sub === "add") {
    if (!rest.length) { err.write("ai-collab: usage: sandbox-hosts add <host[:port]>...\n"); return 1; }
    const result = addSandboxHosts(rest, env);
    if ("error" in result) { err.write(`ai-collab: sandbox-hosts: ${result.error}\n`); return 1; }
    if (!result.added.length) {
      out.write(`already listed: ${rest.map((s) => s.trim()).join(", ")} (${sandboxHostsPath(env)})\n`);
      return 0;
    }
    out.write(`added ${result.added.map(formatHostSpec).join(", ")} → ${sandboxHostsPath(env)}\n`);
    out.write("takes effect on the next sandbox create, reuse, or deploy\n");
    return 0;
  }
  if (sub === "remove") {
    if (!rest.length) { err.write("ai-collab: usage: sandbox-hosts remove <host[:port]>...\n"); return 1; }
    const result = removeSandboxHosts(rest, env);
    if ("error" in result) { err.write(`ai-collab: sandbox-hosts: ${result.error}\n`); return 1; }
    if (!result.removed.length) {
      out.write(`not listed: ${rest.map((s) => s.trim()).join(", ")}\n`);
      return 0;
    }
    out.write(`removed ${result.removed.map(formatHostSpec).join(", ")} → ${sandboxHostsPath(env)}\n`);
    out.write("takes effect on the next sandbox create, reuse, or deploy\n");
    return 0;
  }
  err.write(`ai-collab: sandbox-hosts: unknown command "${sub}"\n${USAGE}\n`);
  return 1;
}
