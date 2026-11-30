# pi

[pi](https://pi.dev) is the fifth harness. The runner drives it as one long-lived `pi --mode rpc` process per session (`runner/adapters/pi.ts`). The ai-collab tools reach pi through its built-in MCP from `scripts/ai-collab-mcp.mjs`, the server every other harness uses. A first-party extension, `lib/pi-extension.mjs`, loaded with `-e`, adds the hooks MCP cannot. Checked with pi 1.7.0 (`@earendil-works/pi-coding-agent`).

## Install

ai-collab needs pi 1.7 or later and installs nothing itself:

```bash
npm i -g @earendil-works/pi-coding-agent@^1.7
```

`available()`, `ai-collab setup` and every session start run `pi --version` (`lib/pi.ts`, cached per binary path and mtime). A missing pi, or one older than 1.7 such as `@mariozechner/pi-coding-agent` 0.73.1, fails with that command, for example `pi 0.73.1 is older than 1.7; install pi 1.7 or later: npm i -g @earendil-works/pi-coding-agent@^1.7`. Both packages install the `pi` binary, so installing 1.7 under the same node replaces 0.73.1.

## What runs

| Piece | File | Role |
|---|---|---|
| Adapter | `runner/adapters/pi.ts` | Spawns `pi --mode rpc -e lib/pi-extension.mjs [--model provider/id] [--session <file>]` in the session folder, with `AI_COLLAB_OWNED=pi` and `AI_COLLAB_PI_APPROVALS=1`; maps rpc events to runner events |
| Version gate | `lib/pi.ts` | The 1.7 floor, the install command, and the ai-collab MCP server entry |
| Extension | `lib/pi-extension.mjs` | Registers the ai-collab MCP server for the session and maps pi events to `scripts/ai-collab-hook.mjs --host pi`; registers no tools |
| OpenShell | `runner/adapters/pi-sandbox.ts` | Uploads the host pi package, its models.json and login, and runs pi in the project's sandbox |

## MCP

The extension calls `pi.registerMcpServer("ai-collab", …)`: the node running pi starts `scripts/ai-collab-mcp.mjs pi` over stdio. Its tools reach the model as `mcp__ai_collab__<tool>` (`mcp__ai_collab__send_to_all`, `mcp__ai_collab__ask_question`, …): pi turns the server name's hyphen into an underscore (measured with pi 1.7.0).

pi's default MCP exposure is `codemode`: tools are callable only from codemode scripts and are not declared to the model. ai-collab sets `exposure: "direct"`, so pi declares every ai-collab tool like a built-in one, with no `tool_search` or codemode step. The first prompt waits up to 10 s for a server with direct tools. pi puts no server instructions in the prompt for direct servers, so `before_agent_start` appends `lib/surfaces/instructions.ts` to the system prompt.

An `mcpServers` entry named `ai-collab` in `~/.pi/agent/mcp.json` (or `PI_CODING_AGENT_DIR`) overrides the extension's registration; the OpenShell sandbox uses that. `/mcp` in an rpc session prints the state, for example `ai-collab: connected, 29 tools (direct)`.

Pi needs no install step from ai-collab: `ai-collab setup --agent pi` checks the version and prints `nothing to install`. Pi's own extensions in `~/.pi/agent/extensions` still load, because the adapter passes no `--no-extensions`.

## OpenShell

`place: "openshell"` runs pi in the project's sandbox `aic-pi-<project>` (owner label `pi-<project>`), staged like Claude's and Codex's (`createCliSandbox` in `runner/adapters/cli-sandbox.ts`):

- The host pi package tree (the one holding `pi` on `PATH`, else the global one beside the runner's node, else `AI_COLLAB_PI_TREE`) goes to `/sandbox/pi/<version>/`; the staged node runs its `dist/bundle/cli.js`. A new version uploads to a new dir.
- `lib/sandbox-app.ts` stages the app, the bus config and token, and writes `/sandbox/home/.pi/agent/mcp.json` with the `ai-collab` server under the staged node, `exposure: "direct"`.
- The host `models.json` goes in as a secret with each loopback provider `baseUrl` rewritten to `host.openshell.internal`; `auth.json` comes with the harness logins.
- pi runs with `HOME=/sandbox/home`, `PI_CODING_AGENT_DIR=/sandbox/home/.pi/agent`, `PI_OFFLINE=1` and the extension at `/sandbox/tools/ai-collab/lib/pi-extension.mjs`. No other host variable or secret crosses.
- The policy (`piPolicy`) lets the staged node reach the bus and each `models.json` provider: loopback ports through `host.openshell.internal`, remote hosts on 443. pi's built-in providers (`auth.json` logins) get no host yet.
- The extension's hooks run in the box, so SessionStart identity and turn-end delivery work there.
- Close lands the work on the host worktree and the last close deletes the sandbox. Team roles are refused (`openshellTeams: false`).

The runner defaults pi to `openshell` where it defaults the other harnesses to it (defaults.json `startPlace`), and a `spawn_agent` pi child runs there (`SPAWN_IN_OPENSHELL`).

## RPC protocol notes

- pi 1.7 changes from 0.73.1 that the adapter and extension handle: a `prompt` answer carries `data.disposition` (`started`, `queued` or `handled`; a `handled` prompt, such as `/mcp`, starts no run, so the adapter ends the run itself); `agent_end` carries `willRetry`, and a `true` value keeps the run open (retry or overflow recovery); `agent_settled` marks when pi will not continue; `before_agent_start` carries `messageType` (`custom` runs skip UserPromptSubmit); `pi.registerMcpServer` and the built-in MCP replace the extension tools.
- Frames are JSON lines on stdin and stdout. Split on `\n` only: Node `readline` also splits on U+2028 and U+2029, which may appear inside JSON strings (`jsonLines` in the adapter).
- A command is `{id, type, ...}`; its answer is `{id, type: "response", command, success, data | error}`. The adapter uses `get_state` (`sessionId`, a UUIDv7, and `sessionFile`), `prompt`, `steer`, `abort`, `compact` (`data.tokensBefore`), `get_session_stats` (`data.contextUsage.tokens` and `contextWindow`) and `set_model` (`{provider, modelId}`).
- `prompt` answers at once; the turn then streams `agent_start`, `message_start`/`message_update`/`message_end` (`assistantMessageEvent.type` `text_delta` carries text), `tool_execution_start`/`tool_execution_end`, and ends with `agent_end {messages}`. The last assistant message's `stopReason` is `stop`, `error` (with `errorMessage`) or `aborted`.
- Compaction streams `compaction_start {reason}` and `compaction_end {aborted, errorMessage}`.
- Resume is `--session <path|id>`; the adapter stores `sessionFile` as the record's resume data.
- `PI_CODING_AGENT_DIR` replaces `~/.pi/agent` (models, auth, sessions); `PI_OFFLINE=1` skips the startup network calls. `pi --list-models` prints a header row, then `provider model …` rows (`parsePiModels` in `lib/models.ts`).
- Extension dialogs reach the client as `{type: "extension_ui_request", id, method, ...}`. `select`, `confirm`, `input` and `editor` wait for `{type: "extension_ui_response", id, confirmed | value | cancelled}`; the adapter dismisses every dialog except its own approval, so pi never waits on one.

## Extension API notes

- An extension is a default-exported (async) factory `(pi) => …`. `pi.registerMcpServer(name, config)` takes an `mcpServers` entry; a file-configured server of the same name wins.
- `ctx.sessionManager.getSessionId()`, `ctx.getContextUsage()` and `ctx.ui.confirm` are available to handlers; `ctx.hasUI` is true in rpc mode.

## Hook map

| ai-collab hook | pi event | What the extension does |
|---|---|---|
| SessionStart | `session_start` | Runs the hook; its context waits for the first prompt, because `session_start` cannot add a message |
| UserPromptSubmit | `before_agent_start` | Runs the hook; adds pending context as a hidden `ai-collab` message; appends the MCP instructions to the system prompt |
| PreToolUse | `tool_call` | Publishes activity; runs the read gate, which can block; asks for approval (below) |
| PostToolUse, PostToolUseFailure | `tool_result` | Appends delivered messages to the tool result; a failure publishes activity only |
| Stop | `agent_end` | A block reason (waiting messages, an AFK answer) starts the next turn as `sendUserMessage(reason, {deliverAs: "followUp"})` |
| PreCompact | `session_before_compact` | Publishes activity |
| Pad injection after compaction | `session_compact` | Runs SessionStart with source `compact`; sends the pad with `deliverAs: "nextTurn"` |
| SessionEnd | `session_shutdown` | Runs SessionEnd when the reason is `quit` |

A runner-owned session's hook stands down as for the other harnesses: the runner delivers messages and publishes events itself.

## Approvals

pi has no permission system of its own. With `AI_COLLAB_PI_APPROVALS=1` (set by the adapter) the extension asks before `bash`, `edit` and `write` through `ctx.ui.confirm("ai-collab:tool_approval", JSON {tool, input})`. The adapter answers from `PERMISSION_TABLE.pi` in `runner/contract.ts`:

| Mode | Asks the operator before |
|---|---|
| supervised (default) | bash, edit, write |
| accept-edits | bash |
| full-access | nothing (on the host it needs `AI_COLLAB_ALLOW_HOST_AGENT=1`) |

A tool the mode asks about becomes an approval card; any other confirm is answered yes at once. A denial blocks the call with "The operator denied this tool call."

## Limits

- Pi is no builder and no OpenShell team role.
- The runner starts pi; there is no terminal start, wake or compact command for pi in `lib/harness.ts`.
- pi has no PermissionRequest hook and no Claude-style async rewake; the confirm approvals and the runner's own wake stand in.
- pi has no native subagents, so `lib/subagent-guard.ts` adds nothing for it.
- `listCommands` returns no slash commands; `/compact` works through the rpc `compact` command, and the model changes with `set_model`.
- No session-title naming.

## Tests

- `test/runner-adapter-pi.test.mjs` drives the adapter against `test/helpers/fake-pi.mjs`: prompt, streamed events and idle; steer mid-turn; abort; approvals; resume by session file; a `willRetry` agent_end; a handled prompt; the runner refusing `openshell` without a sandbox.
- `test/pi-extension.test.mjs` checks the extension registers no tools and one direct `ai-collab` MCP server, and maps the hooks.
- `test/pi-version.test.mjs` checks the 1.7 floor and its install command in the adapter and setup.
- `test/pi-openshell.test.mjs` checks the host and sandbox MCP config, the models.json rewrite and policy, the uploaded install, the sandbox env, and a boxed start.
