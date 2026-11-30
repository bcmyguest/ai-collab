# pi

[pi](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent) is the fifth harness. The runner drives it as one long-lived `pi --mode rpc` process per session (`runner/adapters/pi.ts`). pi has no MCP, so the ai-collab tools and hooks come from a first-party pi extension, `lib/pi-extension.mjs`, which the runner loads with `-e`. Checked with pi 0.73.1 (`@mariozechner/pi-coding-agent`).

## What runs

| Piece | File | Role |
|---|---|---|
| Adapter | `runner/adapters/pi.ts` | Spawns `pi --mode rpc -e lib/pi-extension.mjs [--model provider/id] [--session <file>]` in the session folder, with `AI_COLLAB_OWNED=pi` and `AI_COLLAB_PI_APPROVALS=1`; maps rpc events to runner events |
| Extension | `lib/pi-extension.mjs` | Registers the ai-collab tools and maps pi events to `scripts/ai-collab-hook.mjs --host pi` |
| Tool renderer | `lib/surfaces/render-pi.ts` | Turns the MCP tool list into `pi.registerTool` calls; fills in the session label |

The extension runs the tools in the same worker the MCP server uses (`toolWorkers` in `lib/surfaces/mcp-reload.ts`, `scripts/ai-collab-mcp-tools.mjs pi`). It watches `package.json`, so a deploy restarts the worker and the extension registers the changed tools on the running session. The extension appends the MCP server instructions (`lib/surfaces/instructions.ts`) to pi's system prompt.

Pi needs no install step: `ai-collab setup --agent pi` prints `nothing to install`. The runner lists pi when the `pi` binary is on `PATH`. Pi's own extensions in `~/.pi/agent/extensions` still load, because the adapter passes no `--no-extensions`.

## RPC protocol notes

- Frames are JSON lines on stdin and stdout. Split on `\n` only: Node `readline` also splits on U+2028 and U+2029, which may appear inside JSON strings (`jsonLines` in the adapter).
- A command is `{id, type, ...}`; its answer is `{id, type: "response", command, success, data | error}`. The adapter uses `get_state` (`sessionId`, a UUIDv7, and `sessionFile`), `prompt`, `steer`, `abort`, `compact` (`data.tokensBefore`), `get_session_stats` (`data.contextUsage.tokens` and `contextWindow`) and `set_model` (`{provider, modelId}`).
- `prompt` answers at once; the turn then streams `agent_start`, `message_start`/`message_update`/`message_end` (`assistantMessageEvent.type` `text_delta` carries text), `tool_execution_start`/`tool_execution_end`, and ends with `agent_end {messages}`. The last assistant message's `stopReason` is `stop`, `error` (with `errorMessage`) or `aborted`.
- Compaction streams `compaction_start {reason}` and `compaction_end {aborted, errorMessage}`.
- Resume is `--session <path|id>`; the adapter stores `sessionFile` as the record's resume data.
- `PI_CODING_AGENT_DIR` replaces `~/.pi/agent` (models, auth, sessions); `PI_OFFLINE=1` skips the startup network calls. `pi --list-models` prints a header row, then `provider model …` rows (`parsePiModels` in `lib/models.ts`).
- Extension dialogs reach the client as `{type: "extension_ui_request", id, method, ...}`. `select`, `confirm`, `input` and `editor` wait for `{type: "extension_ui_response", id, confirmed | value | cancelled}`; the adapter dismisses every dialog except its own approval, so pi never waits on one.

## Extension API notes

- An extension is a default-exported (async) factory `(pi) => …`. `pi.registerTool({name, label, description, parameters, execute(id, params, signal, onUpdate, ctx)})` accepts a plain JSON schema as `parameters` (pi-ai's `validateToolArguments` handles non-TypeBox schemas). A thrown error marks the tool result `isError`.
- pi validates arguments before `execute`, so the renderer drops `session` from `required` and `execute` fills in the session label (`sessionLabel` of pi's session id).
- `pi.setActiveTools` throws during loading ("Extension runtime not initialized"); tools registered then start active, so the first listing skips it.
- `ctx.sessionManager.getSessionId()`, `ctx.getContextUsage()` and `ctx.ui.confirm` are available to handlers; `ctx.hasUI` is true in rpc mode.

## Hook map

| ai-collab hook | pi event | What the extension does |
|---|---|---|
| SessionStart | `session_start` | Runs the hook; its context waits for the first prompt, because `session_start` cannot add a message |
| UserPromptSubmit | `before_agent_start` | Runs the hook; adds pending context as a hidden `ai-collab` message; appends the instructions to the system prompt |
| PreToolUse | `tool_call` | Publishes activity; runs the read gate, which can block; asks for approval (below) |
| PostToolUse, PostToolUseFailure | `tool_result` | Appends delivered messages to the tool result; a failure publishes activity only |
| Stop | `agent_end` | A block reason (waiting messages, an AFK answer) starts the next turn as `sendUserMessage(reason, {deliverAs: "followUp"})` |
| PreCompact | `session_before_compact` | Publishes activity |
| Pad injection after compaction | `session_compact` | Runs SessionStart with source `compact`; sends the pad with `deliverAs: "nextTurn"` |
| SessionEnd | `session_shutdown` | Runs SessionEnd when the reason is `quit`; stops the tool worker |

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

- Host places only: `folder` and `worktree`. A `place: "openshell"` start fails with `pi owned sessions cannot use place openshell yet`. Pi is no builder, no OpenShell team role, and a pi child of `spawn_agent` runs on the host (`SPAWN_IN_OPENSHELL` in `runner/runner.ts` leaves pi out).
- The runner starts pi; there is no terminal start, wake or compact command for pi in `lib/harness.ts`.
- pi has no PermissionRequest hook and no Claude-style async rewake; the confirm approvals and the runner's own wake stand in.
- pi has no native subagents, so `lib/subagent-guard.ts` adds nothing for it.
- `listCommands` returns no slash commands; `/compact` works through the rpc `compact` command, and the model changes with `set_model`.
- No session-title naming.

## Tests

- `test/runner-adapter-pi.test.mjs` drives the adapter against `test/helpers/fake-pi.mjs`: prompt, streamed events and idle; steer mid-turn; abort; approvals; resume by session file; the runner refusing `openshell`.
- `test/pi-extension.test.mjs` checks the extension registers the MCP tool names and that `send_to_all` reaches the in-process bus.
