# Sandbox change proposals

An agent inside a sandbox cannot widen its own cage: the host allow-list
(`~/.config/ai-collab/sandbox-hosts.json`) and the toolchain manifest
(`~/.config/ai-collab/sandbox-tools.json`) are operator-owned. When an agent
needs another egress host or another binary, it **proposes** the change; the
operator approves it on the phone card or in the terminal; the approve action
is what writes the shared config and re-applies it to every live sandbox.

## The flow

1. **Propose.** An agent calls the `propose_sandbox_change` MCP tool with any
   of `add_hosts` / `remove_hosts` (entries as `host:port`, `host:port+udp`,
   `*` wildcards, same grammar as `sandbox_policy`), `add_tools` /
   `remove_tools` (names from the host PATH, same grammar as
   `docs/sandbox-tools.md`), and a `reason`. The tool validates the change
   (the delta must fit 200 characters, so the card always shows all of it),
   renders a before/after diff, and posts an approval card to the operator's
   phone; a tool missing from the host PATH is refused at apply time. The tool
   returns immediately with a pending id and the diff text. Nothing is written
   at this point.
2. **Decide.** Only an approve writes anything, and only through a path an
   agent cannot reach:
   - **Phone**: tapping **Approve** posts to the UI server's `/api/approve`
     route, which handles the `sandbox_change` tool before the generic bus
     reply (the same pattern as the limit and PR-request cards); the caller
     is authenticated by the operator session cookie plus the same-origin
     guard. The card text is the UI server's own rendering of the change it
     will apply (`sandboxCardSummary`), never the agent's `summary` field, and
     a card whose change does not validate is not shown.
   - **Terminal**: `ai-collab sandbox approve <id>` (or `deny <id>`) runs on
     the host, outside any sandbox.
   The decision is applied **once**: the first decider claims the proposal
   with an exclusive-create file, so a phone tap and a CLI approve racing
   cannot double-apply.
3. **Apply.** The approve writes both shared configs atomically, then
   re-applies to every managed sandbox: the toolchain is re-staged and
   re-uploaded (new sandboxes get it at boot; live ones get it now) and each
   sandbox's egress policy is re-pushed through the runner's control socket.
   A sandbox that is unreachable is reported, not fatal — the next boot
   converges. The proposal file records the outcome.
4. **Report.** The agent that proposed it learns the outcome two ways:
   `sandbox_change_result` (MCP) or `ai-collab sandbox status <id>` returns
   the decision and the apply report, and the decision is broadcast as a
   system channel message. A denied proposal tells the agent to stop retrying.

## CLI mirror

```
ai-collab sandbox propose --add-host host:port [--add-host ...]
    [--remove-host ...] [--add-tool name ...] [--remove-tool name ...]
    [--reason text] [--json]
ai-collab sandbox pending [--json]     # open proposals, with the host diff
ai-collab sandbox approve <id> [--json]
ai-collab sandbox deny <id> [--json]
ai-collab sandbox status <id> [--json]
```

The CLI runs on the host (it refuses inside a sandbox, where reading the
config would be the whole point of the attack). `propose` is the same path an
agent's MCP tool takes; `approve` and `deny` are the operator's, and they
refuse a managed agent session (`AI_COLLAB_MANAGED=1`) and a non-interactive
stdin — an agent with a host shell cannot decide its own proposal, it must
wait for the UI or a human at a keyboard.

## Threat model

The bus is a shared-token channel: any agent that can talk to it can publish
on any topic, including a forged `reply <id> allow` for someone else's
approval card (the same reason `ask_question` calls bus replies an
"unverified channel broadcast"). So a bus reply alone never applies a sandbox
change. The two paths that do apply it are the ones an in-sandbox agent
cannot reach:

- the **UI server's authenticated route** — the operator's tap is an HTTP
  POST that must carry the operator's session cookie from a same-origin
  request (`web/server/ui.ts`, `caller()` and `assertSameOrigin`);
- the **operator's terminal** — the CLI runs outside the sandbox.

This mirrors `run_in_terminal`, where "the only path to `decideRun` is the UI
server's authenticated HTTP route." A proposal that is never approved stays
pending; a forged reply changes nothing on disk.

The agent writes the card, so the card is untrusted too. Two guards keep the
operator approving exactly what applies: the UI renders the card text from
the `change` field the tap applies, and a proposal id that two cards share
never applies, on the phone (409) or in the terminal (`failed`), so a later
card cannot swap the change after the operator read the first.

## Limits

- The phone card shows the delta and the reason; the before/after lists are
  in the tool's return value and in `pending`, which recomputes the host diff
  from the live config.
- A proposal is one-shot: once decided (applied, denied, or a failed apply
  that consumed the claim) it is terminal. Propose again after fixing the
  cause.
- Policy re-apply needs the runner's control socket; when the runner is down
  the report says so and the change lands at the next sandbox boot.
- `remove_tools` only removes from the shared manifest; it does not touch
  already-running sandboxes' staged toolchains beyond the re-upload.
