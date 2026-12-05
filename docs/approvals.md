# Approvals and questions

## Ask from an agent, reply from the phone

The MCP server (`scripts/temmo-mcp.mjs`, version read from `package.json`) exposes `ask_question`, `wait_for_answer`, `wait_for_operator`, `request_pr`, `fetch_origin`, `reply_to_operator`, `send_to_all`, `send_to_peer`, and `list_sessions`, plus the [agent messaging tools](messaging.md#agent-messaging-tools). With `runInTerminal` on, it also lists `run_in_terminal` and `run_in_terminal_result` on the host ([Run in terminal](run-in-terminal.md)). `ask_question` posts to the same broadcast topic that the phone subscribes to. Use the session label from the hook context. It waits up to 25 seconds by default and returns a question ID if nobody has replied yet. The agent can call `wait_for_answer` with that ID to continue waiting in intervals of up to 45 seconds. `important: true` titles the post "Important question" and records it, so the Stop hook in [AFK mode](afk.md) `on` or `quiet` holds the session until the answer arrives.

With `options` (2 to 6 `{label, description?}`, labels up to 100 characters, descriptions up to 300), the post is an approval card with one question, and the phone shows the same choice card as Claude's `AskUserQuestion`: the operator picks a label or types "Other". `multi_select: true` allows several labels (labels then cannot contain commas). The tool returns `{id, status: "answered", answer, selected, source}`, where `answer` joins the chosen labels with `, ` and `selected` lists them. The question with options takes 500 characters at most.

On the phone, post `reply <question-id> <answer>` to the same broadcast topic. The waiting tool matches the ID, so concurrent questions stay independent. Keep the topic private and authorize only the intended participants. A reply is a message on a shared topic; the tool cannot verify who wrote it. Replies are read by the waiting tool and do not re-enter ordinary agent inboxes.

The UI shows each question as a card with its answer, or an answer field while it is open; **Reply from the composer** still works.

## Create PR from the phone

### From a runner-owned session

In a session the runner owns (an OpenShell sandbox, `TEMMO_OWNED` or `OPENSHELL_SANDBOX` set), `request_pr` needs no tap (`lib/sandbox-pr.ts`). The tool publishes a `pr-request` envelope (`from`, `session`, `id`, `note`) on the broadcast topic, and the runner that owns `<from>#<session>` answers with `pr-request-end`: `accepted` at once, then `done` with `url`, `created` and `branch`, or `failed` with `why`. On the host the runner copies the session's sandbox commits to its host worktree branch (`syncBack` with `commitsOnly`), refuses `main`, `master` and a detached HEAD, pushes the branch with `git push origin`, and opens its PR into main with `gh` through `requestLand`, the code `land.open` uses, with `note` as the body. An open PR for the branch gets the note as its new body instead. The runner posts `PR opened|updated for <address> from <branch>: <url>` to the channel and the tool returns the URL. The sandbox never gets a remote or a token. `wait_seconds` (default 180) bounds the wait; past it the tool answers `pending` and the link still reaches the channel. A session in the project checkout, one the runner does not know, or a runner that does not answer within 10 seconds falls back to the card below (`status: "card"`, with `why`).

A spawned child whose `request_pr` opened or updated its PR has finished its task. If no direct or operator message reaches it within 10 minutes (`PR_IDLE_CLOSE_MS`, `runner/runner.ts` `armPrClose`), the runner closes it, which frees its sandbox and its child slot, and tells its parent `[spawn_agent] <child> closed: its PR <url> is open …`. The branch and the PR stay. A child whose turn still runs closes once it goes idle. Sessions you start yourself stay open.

### The operator card

Elsewhere, `request_pr` (up to 500 characters of `note`) posts a **Create PR** card to the broadcast topic: the agent asks, the operator taps. Nothing waits: the tool returns the card ID at once, and the card stays open until someone acts. The card travels the same approval-shaped envelope (`tool: "create_pr"`, `expiresAt: 0`, `lib/pr-card.ts`) but no hook reads it.

The tap runs entirely on the UI server (`openPrRequest` in `web/server/ui.ts`): it finds the request on the broadcast topic, resolves the requester's **thread from the session address on the envelope** (never from anything the agent sent), refreshes the thread record, and runs the same `land.open` as the thread's Diff tab: push the branch, open or reuse the PR into main, with the note as the proof line. The PR is attached to the thread, the card closes (`allowed` with the url, or `cancelled` with the reason), and a system message posts the URL to the channel, where the requesting agent can read it with `channel_history`. Dismiss closes with `skipped`. Because the agent only needs the bus, this works from an OpenShell sandbox with no git remote and no `gh`. Hosted mode refuses the tap, as it refuses the Diff tab.

## Fetch origin into a sandbox

A sandbox clone has no remote (`uploadClone` drops it), so an agent inside one cannot `git fetch`. `fetch_origin` (default `ref: "main"`) publishes a `fetch-origin` envelope to the broadcast topic; the runner that owns the session answers it (`onNtfy` in `runner/runner.ts`): the host worktree fetches `origin/<ref>`, bundles it down to the sha a marker file in the sandbox remembers (whole ref on the first fetch or after a force-push), and the clone updates its own `refs/remotes/origin/<ref>` from the uploaded bundle (`fetchIntoSandbox` in `lib/sandbox-claims.ts`, the reverse of `landCommits`). The tool waits up to 45 seconds for the `fetch-origin-end` answer and returns `{status: "done", sha, count}`, `failed` with the reason (no live sandbox, a fetch already running), or `pending` to poll again. On `done` the agent rebases or merges against `origin/<ref>` inside the clone.

## Phone approvals

In AFK mode `on` or `quiet`, a permission prompt becomes a card in the UI and a high-priority notification on the phone. In mode `off` the hook returns at once with no decision, so the terminal prompt shows as usual; on Claude Code and Codex it first publishes a [view-only card](#view-only-cards-afk-off).

| Harness | Hook | Phone answer | No answer |
|---|---|---|---|
| Claude Code | `PermissionRequest` (fires only when a dialog is about to show) | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`, or `deny` with a message | `{}` |
| Claude Code `AskUserQuestion` | `PreToolUse`, matcher `AskUserQuestion` (blocks; the `PermissionRequest` of the same call posts no second card) | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{…original input, "answers":{question → label}}}}` (multi-select labels joined with `, `; "Other" text kept as typed) | `{}` |
| Codex | `PermissionRequest` | `behavior` and, for deny, `message` only | `{}` |
| Cursor | `beforeShellExecution`, `beforeMCPExecution` (not registered; see [Unverified](#unverified)) | `{"permission":"allow"\|"deny", user_message, agent_message}` | `{"permission":"ask"}` |
| OpenCode 2 | permission `evaluate` with `effect: "ask"` (tool name = `action`, summary = its `resources`) | the plugin sets `effect` to `allow`, or `deny` with `message` | `effect` stays `ask`: OpenCode publishes its own prompt |

OpenCode runs `evaluate` before it shows its prompt, so while the phone wait lasts (AFK `on` or `quiet` only) the terminal shows no prompt; after `TEMMO_APPROVAL_S` it shows OpenCode's own.

The hook publishes an approval card in the project’s [wire format](ag-ui.md) to the broadcast topic (titled with the session, tool, and summary; priority 4) and holds one streaming subscription. **Allow** or **Deny** in the UI posts `reply <id> allow|deny`; a choice posts `reply <id> {"<question>":"<answer>",…}`. Only a reply the bus stamped operator-verified (posted by the UI server with the operator token) counts; `reply <id> allow` from the ntfy app or another bus client is ignored. The hook reads the first usable verified reply, publishes a read receipt for it, and closes the request with an approval-end record carrying the card ID and reason (priority 1), where reason is `allowed`, `denied`, `answered`, `timeout`, `afk-off`, `cancelled`, `terminal`, or `skipped`.

The wait ends with no decision when `TEMMO_APPROVAL_S` (540 s) passes, when the operator turns AFK mode off, when the operator taps **Skip** (an `approval-end` with reason `skipped` from `operator`; the hook publishes no second end), or when the harness kills the hook. The hook never allows or denies on its own; any failure is no decision. The UI shows closed requests as "Timed out: the terminal prompt took over" or "Closed: answered in the terminal or the agent stopped".

### Auto-mode denials (Claude)

A Claude auto-mode denial shows no dialog, so `PermissionRequest` never fires and no card appears. The `PermissionDenied` hook posts `auto mode blocked <session>: <tool> <command or path> (<reason>)` to the channel in AFK mode `on` or `quiet`, and returns `{}`; it cannot reverse the denial ([hooks reference](https://code.claude.com/docs/en/hooks#permissiondenied-decision-control)). Claude's SessionStart context (`lib/blocked.ts`) tells the session to write the blocked change as a patch with one command that applies it, then ask the operator with `ask_question` (`important=true`) and wait, instead of ending its turn.

### View-only cards (AFK off)

An answer from the UI cannot reach a terminal prompt that is already showing, so in mode `off` the card only mirrors it. The Claude Code or Codex `PermissionRequest` hook publishes the approval fields, cleaned and size-capped as in mode `on`, as a view-only card with `mode: "terminal"` (priority 2, no web push), records the card in the session's `.terminal.json` state file, and returns `{}` at once; the publish is capped at 1.5 s. The UI shows the question and options without answer buttons, labelled "Answer in the terminal", and `POST /api/approve` answers 409. A separate kind keeps readers that answer `approval` envelopes from offering buttons that nothing reads.

Only a mode read as `off` publishes that card. A read that failed is not off: the hook asks the phone like it would in mode `on`, so a headless session whose mode fetch fails never tells the UI the operator is at the terminal while AFK is on. The card's hint follows the live mode from the broadcast history rather than the mode at publish time, so a card that outlives a change never says "AFK is off" while AFK is on (or the reverse for a hook whose read failed).

A later hook event of the same session publishes `approval-end` with reason `terminal` ("Answered in the terminal"):

| Event | Closes |
|---|---|
| `PostToolUse`, `PostToolUseFailure` | the oldest open card with the same tool and summary |
| `Stop`, `StopFailure`, `UserPromptSubmit`, `SessionEnd` | every open card of the session |

`PreToolUse` and `Notification` close nothing: both can fire while the prompt still shows. A denied prompt whose tool reports no failure stays open until the turn ends. A card no event closes expires after `TEMMO_APPROVAL_S`. Cursor and OpenCode publish no view-only card.

**Trust.** Only an operator-verified reply approves; any bus client can still post a reply, which grants nothing. To allow one exact call that auto mode or a rule blocked, an agent calls `request_approval` and the UI signs it. See [Security model](security.md#signed-approvals).

### Unverified

Whether Claude Code skips its `AskUserQuestion` dialog when a `PreToolUse` hook returns `allow` with `updatedInput.answers`, and what happens when the terminal answers first, were not observed in a live session. The Claude Code 2.1.330 binary has the `PreToolUse` output schema (`permissionDecision`, `updatedInput`) and reads `answers` from the `AskUserQuestion` input; the strings do not show the dialog bypass. Cursor's `beforeShellExecution` and `beforeMCPExecution` run before every command, and their only no-decision answer, `ask`, forces Cursor's prompt even for commands it would auto-run, so the installer does not register them; `lib/approvals.ts` keeps the Cursor output shape for when a pass-through answer is confirmed. Codex's `request_user_input` has no hook, so its questions are unsupported.
