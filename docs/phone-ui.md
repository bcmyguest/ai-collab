# Phone UI

The operator UI is a Next.js (App Router) app in `web/`. [`setup`](quick-start.md) builds it and runs it as the `temmo-ui` systemd user service on `http://127.0.0.1:8795`. To run it by hand, see [Install](install.md#the-ui-by-hand).

The server serves every project in `~/.config/temmo/projects.json`, each resolved from its own `root` with its own URL, token file, and peers, plus every auto-joined repo (see [Configuration](configuration.md#auto-join-every-repo-defaultsjson)). It keeps the bus token and raw harness session IDs server-side. The browser sees only public `peer#label` identities.

## UI settings

| Variable | Default | Meaning |
|---|---|---|
| `TEMMO_UI_WORKSPACE` | current directory | Fallback project directory, used only when `projects.json` lists no usable project |
| `TEMMO_UI_PORT` | `8795` | Loopback port for `npm run ui` |
| `TEMMO_UI_ORIGIN` | — | HTTPS origin allowed to post, e.g. `https://temmo-ui.<tailnet>.ts.net` (no trailing slash) |

The UI has no login unless you add [GitHub sign-in](github-sign-in.md). Access control is the loopback bind plus Tailscale. Every `POST /api/*` must come from the UI's own origin (`TEMMO_UI_ORIGIN`, or `http://127.0.0.1:<port>` locally), which blocks cross-site request forgery. Pages carry a per-request script nonce in their Content Security Policy.

## Run as a service

`setup` writes `~/.config/systemd/user/temmo-ui.service` (description "Temmo UI") that runs `next start web -H 127.0.0.1 -p 8795` from the checkout with `NODE_ENV=production`, `Restart=on-failure`, and `UMask=0077`. It keeps an existing unit. A hand-written unit looks like this:

```ini
[Unit]
Description=Temmo messaging UI

[Service]
WorkingDirectory=%h/ai-collab
Environment=NODE_ENV=production
Environment=TEMMO_UI_WORKSPACE=%h/my-project
Environment=TEMMO_UI_ORIGIN=https://temmo-ui.<tailnet>.ts.net
ExecStart=/usr/bin/node %h/ai-collab/node_modules/next/dist/bin/next start %h/ai-collab/web -H 127.0.0.1 -p 8795
Restart=on-failure
RestartSec=2
UMask=0077

[Install]
WantedBy=default.target
```

Run `npm ci && npm run build` in the checkout before `systemctl --user restart temmo-ui`. Each successful build publishes a fresh directory under `web/.next-builds/`. The running service keeps using its original directory until restart. After restarting, you can remove older build directories once no server uses them. Keep the directory named in `web/.next-builds/current`. `next build` records the absolute path of `web/server/ui.ts`; rebuild after moving the checkout.

## Live updates

The browser reads one AG-UI SSE stream from `/api/events` using `@ag-ui/client`. A `STATE_SNAPSHOT` refreshes the chat and session view. In an Activity view (`view=activity`), the same stream replays activity events and then sends new ones as they arrive. See the [AG-UI event protocol](ag-ui.md). The server holds a single bus streaming subscription (`/<topic1>,<topic2>/json`) shared by all browsers and by every project on the same bus. It fetches stored events (`poll=1&since=all`) when it loads a project and reconnects from the last observed timestamp with a one-second overlap. The activity topic's history keeps the newest 3 MB of stored events, and the hub keeps 500 events per topic.

On a phone, drag the list down from its top, or up from its bottom, past 70 px to refresh: the app reconnects its stream like **Retry** and shows the same toasts. The gesture uses touch events only and is ignored while text is selected or the focused composer holds a draft; the page keeps `overscroll-none`, so the browser's own reload never fires.

After a deploy, an open page shows an "Update available" toast when it reconnects; tap Reload to load the new build. The page compares its build id with `GET /api/version`.

**Switching screens is instant.** The console keeps the last view it saw of each of the newest six `/api/events` streams — the state snapshot, the activity rows and the A2UI surfaces (`web/lib/stream-views.js`) — and remembers them for as long as the tab is open. Switching back to a project, a session timeline, Subagents, Raw activity or Home renders that view at once, then the reconnected stream replaces it with the current state; the newest state always wins. Reading a view makes it the most recent, so a screen the operator keeps returning to is never the one dropped. A screen that was never loaded still waits for its first state frame, with the previous project list beside it so the sidebar never empties.

## Home

**Thread chat** (`#project=<p>&level=thread&thread=<id>`, a sidebar thread row) shows the thread's channel posts, oldest first, and posts to its listeners; see [Threads](threads.md#thread-view). Its header's Add agent button starts an agent inside the thread; the new-session composer's `Start in <project> →` picker chooses New thread or an existing thread. The sidebar's Project chat row opens the project chat.

**Home** (`#home`, the landing page, the header's house button, or the sidebar logo) shows one card per session across every project: avatar, human name, `harness#label`, project, state, last action (tool and summary), last active, "started by …", and running subagents nested under the card. A child session whose registry `parent` is listed nests under its parent. Cards group by state; Offline starts collapsed:

| State | Rule (`web/lib/session-state.js`) |
|---|---|
| Waiting on you | an open approval or choice (not expired), or an unanswered important question; none once its agent has posted again |
| AFK hold | online, AFK mode not `off`, the latest row is `turn ended`, and the latest status is `hold`, which the Stop hook publishes only when it waits for the operator (after `wait_for_operator` or an important question). A `start` status ends it when the hold continues with a message or an answer, or at the session's next prompt (Cursor `beforeSubmitPrompt` included), tool call other than the temmo `wait_for_answer` and `wait_for_operator`, subagent start or compaction |
| Working | an open tool call or running subagent under 15 minutes old, or any activity in the last 60 seconds |
| Idle / Offline | the registry PID check |
| Dead | offline, and the card (or a session nested under it) was last active a day ago or more: kept, but behind one tap |

Approvals, choices and questions are answered on the card. The browser opens `/api/events?view=home`; the server adds a `sessions` list to the pushed state and opens each project's status, broadcast and activity topics once on the shared hubs, so Home adds no polling. A project whose topics fail is listed as unavailable.

A runner-owned permission card also shows **Mode: <current> ▾** beside Allow and Deny (under the card when the A2UI surface draws the buttons). The menu lists the runner's permission modes for that harness, keeps `full-access` only for a session in OpenShell, and sends `/mode <mode>` through the `command` action; the card stays open for the pending request whether or not the change succeeds, and the notice line shows the runner's answer. **Allow and switch to auto** appears when the harness offers `auto`: it sends `/mode auto` and allows the request once the runner confirms. Server: `withModeControl` in `web/server/ui.ts` adds `modeControl` to open owned approvals; browser: `web/app/mode-menu.tsx`, `web/lib/approval-mode.js`.

A session whose card is dead is folded into a **Dead** section below Offline, closed by default; tapping its header shows the cards, and the choice is remembered per view like Offline. Only an offline session becomes dead, so a running one never hides.

**Sessions whose worktree is gone are dropped.** When a session was started in a worktree under the project root (`<root>/.claude/worktrees/<name>`, or any `…/worktrees/<name>` path) and that folder no longer exists, an offline session's card is left out of Home, Sessions, the sidebar counts and the waiting count. Its registry entry is kept, so the session's activity, direct chat and `dispose` still work; only the card is hidden. A running session, a sandbox and a plain folder are never judged by this rule (`worktreeGone` in `lib/sessions/registry.ts`).

## Levels

The sidebar (a drawer on phones) lists the projects. Its Decisions button, under the project switcher, opens the Decision inbox with the waiting count beside it. Below 768 px a bottom bar sits under every screen, chats included: **Threads** (the list), **Decisions** (the inbox, with its count), **Tasks** (the current project's board; absent on Home and in the inbox) and **Menu** (the app menu), so the header has no back button and the sidebar no Menu there (`web/app/phone-nav.tsx`). The bar is in the page flow, so the composer always sits above it.

Inside a project, pick a level:

| Level | Tabs | Composer sends to |
|---|---|---|
| Project | **Chat**: the broadcast topic, agent questions and approvals, a completion row per finished session turn, and a live row per busy session. | `all` |
| Sessions | A session selector. With no session picked, the project's session cards. A picked session has **Timeline** and **Subagents**; its ⋯ menu opens **Raw activity**. | The session directly; wakes it if offline. No composer on the session list. |

The hash records the view: `level=session&session=<addr>&tab=activity|subagents|raw`. `tab=activity` is the timeline and the default; old `tab=chat` links open it too.

Tapping a message's sender avatar or name, or an `@peer#session` tag, opens that session's timeline; an `@harness` tag opens the session list. Tapping a completion or live row opens its session. The operator's own messages stay plain.

**Session names** appear next to `harness#label` in the mention picker, the sidebar and the cards. Claude Code: the `session_title` field of its SessionStart and UserPromptSubmit hook input (in the Claude 2.1.330 hook schema). Codex: the thread's newest `thread_name` in `$CODEX_HOME/session_index.jsonl`. OpenCode: the session `title` from `ctx.session.get`, read when the plugin first sees the session. Hooks record it in the local registry at SessionStart, UserPromptSubmit and Stop (`lib/sessions/registry.ts`). Cursor gives none; the UI falls back to the folder name and the first six words of the session's earliest prompt still in the activity history.

A session that holds a live role shows that team and role on the card, in the sidebar, and on its row in the project chat (`product · pm`). The label comes from a running pattern: the session address on that role. A session with no live role shows neither.

Each session card shows **where it runs** after its address: `folder` (the project root), `worktree <name>` (under `<root>/.claude/worktrees/` or any other `worktrees/<name>` path), `openshell` (a registry entry with the `sandbox` marker, which the runner writes for a session it started in OpenShell), else the cwd with `~` for home (`sessionPlace` in `lib/sessions/registry.ts`). A **⋯** menu on each card has **Dispose**, enabled only for an offline session with a registry file. It posts `/api/dispose`; the server checks the address (`peer#16-hex`), that the session belongs to the project and that its recorded process is not running, then deletes `<stateDir>/<project>/registry/<address>.json` (`disposeSession`). A session that still has messages in bus history can reappear as an offline card without a registry entry.

A **Go to agent** button sits on every Home card, its "started by" parent, each subagent run (in threads, the overview and on cards), and each overview row's agent. In chat, tap the agent's name to open its session. A session started by another shows **Back to parent** under its title; a subagent run's view has **Back to parent** to its session's thread.

## Chat and activity views

A session's **Timeline** interleaves its direct thread and broadcast posts with its activity rows by time: each finished turn folds into one **Working on … · N steps** row, and its final reply shows as a bubble. Live tool calls show while a turn runs. The composer sits below. The project chat shows the broadcast topic, with a **finished** row per completed session turn (its first line of the final reply) and a **working on** row per busy session; tool calls stay out of it. **Raw activity** (the session's ⋯ menu) lists every tool call unfolded.

Rows render by type: prompts as user bubbles, assistant text as Markdown, tool calls as an icon, the tool name, and a one-line summary (tap to see the input), results as a collapsed preview (tap to expand; **Full output** opens the attachment), and errors in red. A call and its result share a row when the harness supplies a call ID. A `compact` row marks a context compaction. **Working…** shows while an agent's latest event is a tool call without a result (for at most 15 minutes). The view follows the newest row like the chat and keeps the last 500 rows.

Use **Attach image** in the chat composer to preview and send a PNG, JPEG, GIF, or WebP image up to 15 MB, with an optional caption. Chat displays images inline in both directions. Tap a filename to open the full image. Use a text message to start a new agent or team with a tag.

`/api/file/<name>` serves a `text/plain` file only when an activity event in memory references it; chat topics still serve images only. Each file is downloaded into a local cache once and then read from disk, so reloads and extra devices cost no refetch ([one download per attachment](messaging.md#one-download-per-attachment)).

### Clear chat

The project header's eraser button and a session's ⋯ menu **Clear chat** hide the chat before now, after a confirm, on every device. Messages and turns stay on the bus and in the UI archive, and agents still see them. A **Chat cleared** strip above the chat offers **Show earlier**, which brings the earlier chat back. The `clear-history` action stores one marker per project or session chat in the UI history database (`cleared` in `web/server/history.ts`); the snapshot's `cleared` field carries it and `afterClear` in `web/lib/project-feed.js` filters messages and activity rows by time.

### Read state

The conversation shows the live thread. There is no History panel. Read positions are saved per conversation and GitHub account. When GitHub sign-in is disabled, browsers share the operator's read position.

The UI service archives events under its state directory while it runs, including when browsers are closed. After a restart or a bus outage, the first run can recover only the events still available from the bus. Attachment downloads follow the existing attachment cache policy.

### Subagents

Each subagent run folds into one collapsed row in its parent's thread, **Subagent · <type> · running/done · N steps** (N counts tool calls); tap it to show that run's rows indented below it. A step is one tool use: its call row, or its result alone. The page remembers which runs are open until it reloads.

A run is **running** while it has a row from the last 2 minutes, **idle** after that, and **done** at its stop row, at the parent's `<task-notification>` prompt with that `<task-id>` and a final `<status>`, or when the parent's Agent tool result says `"status": "completed"`; that result's `agentId` also gives the run its description. The "N subagents" badges on Home count running runs only.

The session's **Subagents** tab lists each run: type, parent session, running or done, step count, description, start time and last action. Tap one to see only its rows (`&tab=subagents&run=<id>`).

A run row's **Go to subagent** button, and a run row in the thread sidebar, open the run's transcript as the main chat: `level=session&session=<parent>&subagent=<run id>`. A bar above the chat names it (**Subagent · <type> · <description>**, then its state and step count) and its **Back** button returns to the parent session's chat; browser back does the same. The chat shows the run's start, texts, tool groups and stop row. An open side panel stays beside it. A run no longer in the recent activity shows "That subagent run is not in the recent activity."

A tool group that holds a `spawn_agent` call gets a **Go to spawned agent** button per child address its result names (`status`, `session` in `lib/spawn.ts`); it opens that child's session chat.

On 2026-11-21 the `ai-collab-temmo--activity` topic held only `tool_result` rows inside subagents and no `tool_call`, `text`, or subagent start/stop rows at all: none of Claude's `"async": true` registrations (PreToolUse, MessageDisplay, SubagentStart, SubagentStop) had published, so runs showed 0 steps before the step-counting rule above.

## Composer

The line above the box names where a post goes: **Everyone in <project>**, or **Direct to <name>** with the session's short name. Hover it for the raw address.

Type `@` or tap **Mention** to tag a session or harness in a post. A tagged session also gets the post in its direct chat. A tagged harness (`@codex`) gets it in each of its running sessions; with none running, the UI starts one at the project's default start place (defaults.json `startPlace`, OpenShell when the project offers it; see [Configuration](configuration.md)) with the post as its first prompt, at most one start per 10 seconds. A tag posted in a thread's composer starts in the thread's worktree and joins that thread, so it never opens a new one ([Threads](threads.md)). The picker matches fuzzily on address, session name, harness and model, and lists `harness:model` options: `@codex:gpt-5-codex` always starts a new session with that model, if the harness lists it (else the toast says `unknown model`). A post whose tags are **all** `harness:model` starts those sessions and reaches nobody already running: its envelope carries `startOnly`, so no hook, waiter or runner delivers it to a running session (a post that also tags a plain harness, a session or a team is an ordinary post). The toast says what each tag did. Tap a session in the sidebar (the menu on a phone) to chat directly. For a locally registered session, pending direct messages appear in **Queued messages** above the composer. **Edit** updates the text, **Cancel** removes the message from delivery and marks it **Canceled** in the thread. **Retry delivery** requests a poll at the next hook and attempts to wake an idle session. These actions use the shared local inbox state and are available until a delivery path claims the message. Tap **Reply from the composer** under a question to answer an MCP question on the broadcast topic. Mention options, the session picker, and the sidebar show when each session and harness last sent a `msg` envelope (`3m ago`, `never`), computed from history the server already holds.

In a session chat, **Actions** opens the slash commands this session's harness supports (a bottom sheet on a phone, 44 px rows). A command that takes arguments opens a submenu of its values, so `/mode` lists the modes the approval card's mode menu lists (`web/lib/approval-mode.js` `cardModes`: the harness's runner modes, full-access only in OpenShell, from the snapshot's `runnerMode`) and `/team-permission` lists teams, then modes; tapping a value sends the whole command. **/afk** lists on, quiet and off and sends `/afk <mode>`, which sets AFK mode for every project. Commands the harness lacks are listed, disabled, under **Not available for <harness>** with the reason from `web/lib/slash-commands.js`. Below 640 px the **Mention** button shows only its icon so the row fits at 360 px. The `/mode` row shows a badge with the routed session's live mode, and its submenu checks that mode; the `/mode` and `/permission` typeahead marks the same value **now** (`markCurrent` in `web/lib/slash-commands.js`). Each agent's menu follows the agent the composer routes to. A terminal session's live mode is unknown to the UI, so nothing is marked there. Source: `web/app/composer-actions.tsx`, `web/lib/composer-actions.js`.

A tag that starts nothing says so in the chat, not only in the small note on the post. When a start is refused (the project is paused, the model is unknown, the harness is not available here, a second start inside 10 seconds, a failed spawn), temmo posts a system message from the operator address in the chat you wrote in, for example `@cursor:grok-4.7-medium did not start: New work is paused for this project. Resume new work to start it.` In the project chat it carries `startOnly`, so no running agent reads it. When a tag-started session ends with a usage-limit or plan-limit error and no reply, the same kind of message names the harness and the reset time if the error gives one (`@codex:gpt-6.2-sol ended without a reply: Limit reached · codex:gpt-6.2-sol · resets 13:14.`). It reads the session's log with the shared classifier in `lib/limits.ts` (`lib/start-limit.ts`); it starts no fallback, and the limit fallback chain is unchanged. The watcher lives in the UI process, so a UI restart while the session runs drops that notice.
The picker also lists each open subagent run as `@session/run`; the post goes to its session with `for_subagent`, and the session relays it to the run.

## Teams

Teams are named rosters of `harness` or `harness:model` members (for example `light-team: [claude:haiku, codex:gpt-5-codex]`). Create them with **Teams → Create** in the sidebar, `temmo team create`, or a `teams` object on the project's `projects.json` entry; global defaults come from `~/.config/temmo/teams.json` and project names override.

The mention picker lists configured teams. Post `@light-team <task>` in the project chat to start a new Claude orchestrator with the roster and instructions to split work using `team_start` / `team_status` (MCP or CLI). Post the same tag in a session chat to make that session the orchestrator; it receives a direct message with `for_team` set. The CLI mirrors MCP: `temmo team list|create|delete|start|status`. Member sessions are recorded under `$TEMMO_STATE_DIR/<project>/teams/<name>.json`.

## Patterns

The Patterns page (the project's **Teams** view, in the rail on a computer and the bottom bar on a phone) lists patterns, teams and recent runs. Open a pattern to see its roles, graph, handoffs and runs; **Raw** shows its `team.dot` text. **Edit** opens the DOT editor for a project pattern: a graph above the text on a phone (390 px), side by side on desktop. The graph redraws about 300 ms after each edit; a parse error shows its line and that source line. **New team** starts from the shipped template. Details: [Teams and patterns](teams.md).

**Send now** adds `urgent: true` to the send request, and a message whose envelope has `urgent: true` shows ⚡. See [Urgent messages](messaging.md#urgent-messages-send-now).
When a direct phone message targets a Claude or Codex session with a visible draft in a local tmux pane, the composer holds the message before publishing. Tap **Send anyway** to publish it immediately, or use **Send** again after clearing or submitting the terminal draft. The check is best effort and uses the terminal cursor row.

The **AFK** switch in the header sets the operator mode to `on`, `off`, or `quiet`. Each change publishes a mode record to the broadcast topic of every project. The latest mode envelope in history is the current mode (none means `off`); the chat never shows mode envelopes. See [AFK mode](afk.md).

## Start a session from the phone

Each project in the sidebar has a **+** button that opens the **New session** panel, a composer shaped like Cursor's new-agent composer. The prompt box comes first (placeholder **Plan, search, build anything**), and under it one row of pills: **mode** (Agent / Ask / Plan) and **model**. Below the card a toolbar says where the session starts: an **Environment** select (Local folder / New worktree / Existing worktree / OpenShell) and a **branch** button beside it. Enter sends and Shift+Enter inserts a newline on a keyboard; on a phone Return types a newline and the round arrow at the end of the row sends. The model list is searchable and grouped by harness, the harness comes from the chosen model rather than from text typed into the prompt, and the panel opens the session's chat once it reports.

The panel opens on `defaults.json`'s `startDefault` (built in: `cursor:deepseek-v41-flash-1017-high`) when that harness can start here and lists the model, else on the first startable harness with its first listed model. The mode pill lists only the modes the chosen harness has, each mapped to that harness's own read-only switch, and Agent (the normal, editing mode) adds no flag:

| Harness | Ask | Plan |
|---|---|---|
| Claude Code | — | `--permission-mode plan` |
| Codex | — | `-s read-only` |
| Cursor | `--mode ask` | `--mode plan` |
| OpenCode 2 | — | `--agent plan` |

The branch button reads `main` for the folder, `from main` for a new worktree and OpenShell, `feat/x from main` once a new branch is named, and the worktree's folder name for an existing worktree. For New worktree it opens a search of the project's local and remote branches, newest commit first; the server filters and caps the list at 50 and marks the matched text. Choosing a branch makes it the base. Typing a name no local branch has offers **Create branch \<name> from \<base>**. Typing `#123` offers that pull request's head when `gh` is installed, disabled until the PR's commit is fetched; without `gh` the row is absent. For Existing worktree the same button lists the project's linked worktrees with their path and `dirty`, `locked` or `detached` marks, and Send waits until one is chosen. Arrows move, Enter chooses, Escape closes; on a phone the list opens as a sheet and every control is 44 px tall. The toolbar reads `GET /api/refs?project=<p>&kind=branches|worktrees&q=<text>` (`git for-each-ref --sort=-committerdate refs/heads refs/remotes` and `git worktree list --porcelain`; refused in hosted mode).

The environment select lists only the places the project's snapshot reports: the folder always, a new git worktree when the root is a git repo and `git` is installed, and the OpenShell sandbox when `TEMMO_OPENSHELL_SANDBOX` names one and `openshell` is installed, or when the root is a git repo, `openshell` is installed and the runner's control socket exists. It preselects `defaults.json`'s `startPlace` (default `openshell`) and offers OpenShell only to a harness that can run there; the panel always sends the chosen place. A start that names no place gets `startPlace` when the harness can use it, else the folder. The server accepts only a project name from `projects.json` and one of `claude`, `codex`, `cursor`, `opencode` that is in the project's peers and on `PATH` (plus Node's directory and `~/.local/bin`). The only path it takes from the client is `worktreePath`, and only when it equals a linked, non-prunable entry of `git worktree list` for the project; `base` must resolve with `git rev-parse --verify --end-of-options <base>^{commit}` and `branch` must pass `git check-ref-format --branch` and not exist yet. Each is refused when it starts with `-`, holds whitespace, a control character or `@{`, or names a place other than worktree. It spawns the harness detached, with `shell: false`, in the project's `root`, at most once every 10 seconds:

| Harness | argv |
|---|---|
| Claude Code | `claude --bg [--worktree <name>] [--permission-mode plan] [--model <m>] <prompt>`; with a `base` or `branch`, `--worktree` is dropped and Claude starts in a worktree git made (Claude's `--worktree` takes no base ref) |
| Codex | `codex exec --json [-s read-only] [-m <m>] <prompt>` |
| Cursor | `cursor-agent -p --trust --output-format stream-json --workspace <root> [--mode ask\|plan] [--model <m>] <prompt>` |
| OpenCode 2 | `opencode run --format json [--agent plan] [-m <provider/model>] <prompt>` (cwd is the root or worktree; the run uses OpenCode's background server, where the plugin runs) |

Slash commands in a session chat: `/permission <mode>` takes a runner mode (`supervised`, `accept-edits`, `auto`, `full-access`) or `auto-afk`, for every harness; Claude's `default`, `acceptEdits` and `bypassPermissions` map onto runner modes, and replies and errors use runner names. A runner-owned Claude, Codex or OpenCode session changes at once, as `/mode` does (`auto-afk` is `supervised` while AFK is on or quiet). A terminal Claude session stores the Claude name in its registry entry for its next start or wake. While that name differs from the running mode, the next phone approval card reads "Allow · switch to <mode>", and its Allow also switches the running session (a `setMode` update in the `PermissionRequest` hook answer; `lib/approvals.ts`). A terminal Claude session in Claude's auto mode posts no approval cards: Claude's own prompt handles what auto mode does not approve. A terminal Codex or OpenCode session, and any Cursor session, refuses it. `/afk on|off|quiet` in any chat sets AFK mode for every project, as the sidebar switch does. `/team-permission <team> <mode>` asks the operator to Apply or Cancel on a phone card and rewrites that `team.dot`'s `permission` attribute only on Apply. `/permission` refuses `full-access` outside OpenShell with "full-access runs only in OpenShell" unless `TEMMO_ALLOW_HOST_AGENT=1`; `/team-permission` takes Claude values and refuses `bypassPermissions` outside OpenShell. `/mode <mode>` changes a runner-owned Claude, Codex or OpenCode session's mode at once (a runner mode, or a Claude name such as `default`); the runner refuses `full-access` outside OpenShell unless `TEMMO_ALLOW_HOST_AGENT=1`, and a terminal session gets "needs a runner-owned session". `temmo mode <peer#session> <mode>` does the same from a shell and refuses inside an agent session.

The start request body is `{project, harness, prompt, model?, startMode?, place?, worktree?, openshell?, base?, branch?, worktreePath?, permission?}`; with `place: "worktree"`, `base` and `branch` give `git worktree add -b <branch or temmo/<harness>-<stamp>> <root>/.claude/worktrees/<name> <base commit>`, and `worktreePath` starts in that existing worktree instead; `permission` is a Claude permission mode for that launch, refused for `bypassPermissions` outside OpenShell and with code mode or an OpenShell place (`startMode` is the mode pill's `agent`, `ask` or `plan`, and an unnamed mode is `agent`; `worktree: true` and `openshell: true` choose the place; both at once is rejected). A `startMode` the harness does not have is rejected with 400 before anything spawns. A `model` must be in the harness's allowlist, which the `models` action (`POST /api/models`, body `{}`) returns as `{claude:[...], codex:[...], cursor:[...], opencode:[...]}` (`opencode` is empty unless the project's peers list it, or list nothing). The panel's model pill lists those names grouped by harness; the mention picker in the ordinary chat composer lists the same names as `@harness:model` tags:

| Harness | Allowlist source |
|---|---|
| Claude Code | fixed: the aliases and full ids in the [model configuration docs](https://code.claude.com/docs/en/model-config#model-aliases) (`fable`, `opus`, `sonnet`, `haiku`, `best`, `opusplan`, `sonnet[1m]`, `opus[1m]`, `claude-…` ids) |
| Codex | slugs not marked `hide` in `$CODEX_HOME/models_cache.json` (Codex's model catalog cache), plus `model` from `config.toml` |
| Cursor | `cursor-agent --list-models`, cached a day in `$TEMMO_STATE_DIR/models-cursor.json` |
| OpenCode 2 | first word of each `opencode models` line shaped `provider/model[#variant]`, cached a day in `models-opencode.json` |

Any other value is rejected with 400 before anything is spawned.

The prompt is one argv element, 1-4000 characters, and may not start with `-`. No flag skips permissions or the harness's own sandbox. Codex gets one trust flag, `--dangerously-bypass-hook-trust`, because a headless `codex exec` otherwise fires no hooks at all (Codex runs a plugin's hooks only when the interactive `/hooks` review has persisted their trust; see [Install](install.md#codex)). Output goes to `$TEMMO_STATE_DIR/<project>/starts/<time>-<harness>.log`. The child gets no `TEMMO_*` settings, so its hooks find the project from `projects.json` by its cwd, like any session; it gets `TEMMO_WAKE=1`, so its first prompt is not mistaken for the operator at a terminal. The server waits up to 15 seconds for the id the CLI prints (Claude: a UUID in its output; Codex: `thread.started` `thread_id`; Cursor: `session_id`; OpenCode: `sessionID` on its JSON events) and returns the session's public address `harness#label`; the raw id stays in the log. The UI links the session once its `SessionStart` status arrives.

**Where to start.** A second picker offers only the places the server can use:

| Place | Shown when | argv |
|---|---|---|
| In the project folder | always | as above |
| In a new git worktree | `root/.git` exists and `git` is on `PATH` | Claude: `claude --bg --worktree temmo-claude-<UTC stamp> <prompt>` (Claude makes its own worktree). Codex, Cursor: `git -C <root> worktree add -b temmo/<harness>-<stamp> <root>/.claude/worktrees/temmo-<harness>-<stamp>`, then the harness argv with that folder as cwd (and Cursor's `--workspace`) |
| In the openshell sandbox (shared) | `TEMMO_OPENSHELL_SANDBOX` is a valid name and `openshell` is on `PATH` | `openshell sandbox exec --name <sandbox> --workdir <root> --no-tty --no-login-shell -- <harness argv>`, the wrapper wake uses (`lib/sessions/control.ts`) |
| In the openshell sandbox (runner) | no `TEMMO_OPENSHELL_SANDBOX`, a git root, `openshell` on `PATH`, the runner socket present | `POST /v1/sessions` to the runner with `place: "openshell"`: a runner-owned session in the project sandbox `ai-collab-<project>` (see [OpenShell](owned-sessions-contract.md#openshell)) |

The server validates the place against that list; a failed `git worktree add` starts nothing.

**What each harness needs in the runner's sandbox.** The runner starts a new git worktree, uploads a clone of it, and on close fast-forwards the worktree to the commits made inside (loose edits become one `chore(openshell)` commit). A branch that moved on the host keeps the download under the state directory (`$TEMMO_STATE_DIR/sandbox-back/`) and logs its path; the sandbox copy goes when the sandbox's last claim drops, so that download can be the only copy.

| Harness | Runs there | Needs |
|---|---|---|
| Cursor | yes; live 2026-11-23: DeepSeek replied `OK`, committed a file, and the commit landed on the host worktree | the host CLI tree (uploaded once per sandbox, about 540 MB), `~/.config/cursor/auth.json`, `CURSOR_AGENT_ALLOW_PROCESS_INSPECTION=1` and a policy for Cursor's API hosts; the runner adds both when `TEMMO_OPENSHELL_POLICY` is unset |
| Claude | no: falls back to the folder | the runner's Claude adapter runs the Agent SDK in the runner process and has no sandbox launcher yet. The runner already copies `~/.claude/.credentials.json` into every session sandbox. Claude works in a sandbox as a [builder](builders.md) |
| Codex | no: falls back to the folder | the adapter runs in OpenShell only as a tracked builder; `$CODEX_HOME/auth.json` is already copied into every session sandbox |
| OpenCode | no: falls back to the folder | no sandbox launcher in its adapter; OpenCode free hits `provider.free-limit` inside builders |

**Unverified.** Only fake executables were run (`test/start-places.test.mjs`, and the 390 px browser check). Whether `claude --bg --worktree` works together, whether the sandbox has the project at the same path, and whether hooks inside the sandbox reach `projects.json` and the bus were not checked. Whether `claude --bg` prints the session ID that its hooks report, and whether `cursor-agent -p` runs in a workspace it has not trusted, were not checked.

## Wake, compact, and context alerts

Each hook records the harness process as its PID plus the process start time (field 22 of `/proc/<pid>/stat`), so a reused PID never counts as the session. A session counts as online only while that pair matches a live process.

| Action | Session running | Session exited |
|---|---|---|
| Direct message (wake) | `queued`: the next hook delivers it | Resume the exact session: `claude --print --resume`, `codex exec --dangerously-bypass-hook-trust resume`, `agent --print --resume`, `opencode run --session <id>` |
| Compact | Codex: `thread/compact/start` over the local app-server daemon when the thread is loaded there and idle. OpenCode: as when exited. Otherwise `requested`: an urgent operator message asks the session to finish its step, and the operator runs `/compact` | Claude: `/compact` through the Claude Agent SDK (`query` with `resume`). Codex: `thread/compact/start` over `codex app-server`. OpenCode: `opencode api session.compact --param sessionID=<id> --data {}` (the server's `POST /api/session/:sessionID/compact`). Cursor: `unsupported` |

For OpenCode the recorded process is the OpenCode server that runs the plugin (the background service, or the TUI's private server with `--standalone`), so a session counts as online while that server runs, like an idle Claude session in its terminal.

The wake banner disappears once the session reports a hook or status after the wake began, or is online again after the wake finished; a failed wake keeps its Retry, hidden while the session is online. A direct message to a running session returns `wake: {status: "online"}` with no note; its ticks show delivery.

Compacting a running session, per harness:

| Harness | Outside trigger | What Compact does |
|---|---|---|
| Codex | The TUI attaches to the local app-server daemon (`daemon_auto_start` in `codex features list`); `codex app-server proxy` connects another client to it. The protocol (`codex app-server generate-json-schema`) has `thread/loaded/list`, `thread/read` (status `idle` or `active`), `thread/resume` ("If thread_id identifies a running thread, app-server rejoins that thread"), and `thread/compact/start`. | Lists loaded threads; if the thread is loaded and idle, rejoins it with only its id and compacts it. A busy thread or one outside the daemon gets the urgent request; press Compact again once its turn ends. |
| Claude Code | None documented. [Hook outputs](https://code.claude.com/docs/en/hooks#precompact-output) cannot start a compaction (PreCompact only shapes one), a Stop `reason` is text for the model, and `/compact` runs only when typed in the session or sent from [Remote Control](https://code.claude.com/docs/en/remote-control). | Urgent request; run `/compact` in the terminal or from Remote Control. |
| Cursor | None found. `cursor-agent --help` and `cursor-agent acp --help` list no compaction command or flag; the ACP handler bundled in cursor-agent 2026.11.22 dispatches `session/new`, `load`, `resume`, `fork`, `list`, `status`, `prompt`, `cancel`, `set_mode`, `set_model` and `set_config_option`, with no `session/compact`; no `/compact` command string appears in the bundle. Not run against a live session. | Urgent request; run `/compact` in the session. |

### Compact on a runner-owned session compacts in place

A session the runner started (an owned session) has a live handle, so Compact runs the harness's own trigger there
instead of asking the agent by message. The runner's control socket serves `POST /v1/sessions/:harness/:label/compact`,
and the UI's Compact button and `/compact` reach it first; a terminal session, which the runner does not own, still
falls back to the paths above.

| Harness | In-place trigger | Reported |
|---|---|---|
| Claude Code | `/compact` typed into the live Agent SDK query (a local slash command: it bypasses the loop and emits `local_command_output`). | The `compact_boundary` `pre_tokens`/`post_tokens`. |
| Codex | `thread/compact/start` on the session's own thread over its app-server. | The compaction turn's first and last `thread/tokenUsage/updated` totals. |
| OpenCode | `POST /api/session/<id>/compact` (`session.compact`), the same call the terminal path makes. | No counts the service returns; the timeline shows its `session.compaction.*` rows. |
| Cursor | None; the runner answers `unsupported`, and the UI keeps the request-and-retry path. | — |

A Compact during a running turn is refused with `The session is mid-turn; compact it once the turn ends`, so `/compact`
never lands in the middle of the agent's step. The compaction never opens an AG-UI run of its own; the adapter still emits
the `compact` step so the timeline and the compaction map show it.

temmo never writes another process's transcript or rollout files.

**Unverified.** The live Codex path ran only against a fake daemon proxy; no real running thread was compacted, and whether the daemon rejects `thread/compact/start` when a turn starts between `thread/read` and the request was not checked. The in-place Claude path was checked against a fake SDK query that answers `/compact` the way the CLI does, and the OpenCode path against a fake service; neither ran against the live harness.

Concurrent requests for one session share a single run. A wake and a compact never run at the same time. The child gets no `TEMMO_*` variables. Its own hook reads the private project config.

| Variable | Default | Meaning |
|---|---|---|
| `TEMMO_WAKE_RUNNER` | `host` | `host` runs the harness directly. `openshell` runs it with `openshell sandbox exec`. |
| `TEMMO_OPENSHELL_SANDBOX` | — | Sandbox name, required when the runner is `openshell`. |

Context alerts post one context alert to the broadcast topic each time a session's current context rises above 200,000 tokens. A sample of 200,000 or fewer re-arms the alert, and a failed publish retries on the next sample. Agents skip these envelopes. The sources are the harnesses' own counters, read locally:

| Harness | Source |
|---|---|
| Claude Code | Last assistant `usage` in the transcript: `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` |
| Codex | Last `token_count` event in the rollout: `info.last_token_usage.total_tokens` |
| Cursor | `preCompact` hook `context_tokens` (sampled only before compaction) |
| OpenCode 2 | last `session.step.ended` event's `tokens`: `input + cache.read + cache.write`, passed as `context_tokens` |

## Decisions

Home's **Operator decisions** list and the decision inbox (`#inbox`, **Waiting on you**) hold every open decision across projects (`projectDecisions` in `web/server/ui.ts`): open approval and choice cards, unanswered `ask_question` questions, and usage-limit cards from each broadcast topic, plus suspended pattern runs. Task questions (`task ask`) wait on the task board under **Needs your decision**. A question or approval stops counting once its agent posts again (`latestPosts`, `pendingBySender` in `web/server/ui.ts`): a prompt answered in the agent's terminal leaves no reply on the bus, and the agent only posts again once it has moved on. An `ask_question` the asker still lists in its open-question file (`<session>.questions.json`, `lib/questions.ts`) is the exception: it stays until an answer, a skip or the end of its runner session, whatever the asker posts meanwhile.

**Skip** dismisses a decision without answering it. It sits on every decision row, on open approval and question cards in chat and on Home, and beside **Decide** on a task question. `POST /api/skip` takes `{project, id}` for a card or `{project, taskId}` for a task question:

| Decision | What Skip does |
|---|---|
| Permission approval or `AskUserQuestion` choice | Publishes `approval-end` with reason `skipped` from `operator` and no reply. The waiting hook returns no decision, as on `afk-off`, so the harness shows its own terminal prompt; nothing is allowed or denied. |
| `ask_question` question or choice | The same `approval-end` removes the card from the queue and clears its wait. The tool returns `status: "skipped"`, or the Stop hook resumes the agent with a skip notice if it was waiting. |
| Usage-limit card | The same `approval-end`, and the stored card is marked skipped, so no pick is accepted. The next report of that window opens a fresh card. |
| Task question | Clears the question (as `task_update clear_question`) and adds the progress line `Skipped by operator`. Nothing goes to the channel. |
| Suspended pattern run | Not offered: the run has no prompt to fall back on. Resume it, or leave it waiting. |

A closed card shows **Skipped**. A second Skip, or an answer after a Skip, returns 409. A runner-owned approval offers no Skip and the route answers 409, because the runner session has no terminal prompt to take over.

## Landing from the phone

An agent finishes a branch with `temmo land finish <branch> --proof <file>`. With a GitHub `origin` and a signed-in `gh` it pushes the branch (never `main`) and opens a draft PR into `main` with the proof in its body, or reuses the open one. Otherwise it files a review packet on the project's task board and pushes nothing. `--landing pr|packet|branch` forces one path; a team sets it with the graph attribute `landing` ([Teams and patterns](teams.md#landing-policy)). `temmo land request <branch>` pushes the branch and opens a ready PR (not a draft); `--proof <file>` puts the commits and the proof in its body. Without flags both commands take the PR title and body from the commits; `--title "<text>"` and `--description <file>` set an author-written title and body instead. The `land` skill (`skills/land/`) tells agents to write both.

**Create PR** in a thread's Diff tab does the same for the thread's branch (`POST /api/land` with `{action: "create-pr", project, thread}`, optional `proof`). It opens a ready PR into `main` or reuses the open one, attaches it to the thread, and is hidden while the thread has an open PR. It takes the same sign-in and same-origin checks as the merge, and refuses hosted mode. GitHub only for now: it uses `gh`.

**Land green reviews** on Home (`POST /api/land-reviews`) opens the PR for each review answered "merge when green" whose branch tip still equals the submitted commit. It never pushes `main` and leaves each task in review; the receipt reads **PR opened**.

The Land panel needs `gh` signed in on the host, the host checkout at `/home/b/ai-collab`, and a systemd user manager for the deploy unit. `temmo deploy` needs the same checkout on `main`, Node with npm (`mergeNode` resolves mise's Node when the running one lacks npm) and the deploy lock in the state directory.

The Home **Land** panel lists the open PRs into `main`: title, branch, `+` and `-` lines, check state, and a link to the PR's files. **Merge** is enabled only when every check succeeded. A PR with pending, failing or no checks cannot merge.

**Merge** sends `POST /api/land {number, headSha}`. It takes the same sign-in and same-origin checks as approvals. The host runs `gh pr merge <n> --merge --match-head-commit <headSha>`, so a push made after the operator looked returns 409 and merges nothing. After a merge, the UI starts `temmo deploy` as a transient unit with `systemd-run --user --collect`.

### `temmo deploy`

Runs in the host checkout (`/home/b/ai-collab`):

| Step | Result line |
|---|---|
| Another tree is deployed (`--from`) | `skipped: <ref> is deployed; run temmo deploy --main to return` |
| Tracked files changed, or checkout not on `main` | `skipped: <reason>`; nothing pulled |
| `git pull --ff-only` fails | `skipped: git pull --ff-only: <git message>` |
| HEAD unchanged after the pull | `skipped: HEAD unchanged at <sha>` |
| Runner turns in flight, or the DBOS app version changes | `skipped: <reasons>; --force restarts anyway` (`--if-moved` defers, then drains turns instead: [Auto-deploy on a busy runner](deploy-drain.md)) |
| `npm ci --include=dev`, the build, the UI restart or the UI verify fails | `failed: <step>` |
| Pull moved HEAD and the deploy succeeds | `deployed <old>..<new>` |

A deploy builds with `npm run build`, checks again for in-flight turns and a DBOS app-version change, points the deploy link at the tree, restarts `temmo-ui` once, and runs `deploy/verify-ui.mjs` against it. Then the CLI publishes the line to each operator's broadcast topic and writes it to `deploy-last.json` in the state directory. Last, it restarts `temmo-bus` and `temmo-runner` in one transient unit, so each service restarts once. The Land panel shows the last line. Only a deploy that moved HEAD restarts services.

The in-flight check asks the runner socket for sessions in status `running`; a runner that does not answer counts as idle. The DBOS check compares `DBOS_APP_VERSION` in `lib/workflows.ts` of the running tree and the new tree; it reads files only, never Postgres. `--force` skips both checks.

Two deploys never run at once: the first holds `deploy.lock` in the state directory, and a second run prints `skipped: another deploy is running`. The lock records its owner pid. A lock whose pid is gone (a crash) is taken over on the next run.

### Deploy a branch or worktree

`temmo deploy --from <branch|path>` serves another tree, so the operator can try a branch on the phone before landing it. It is a Linux development tool.

- A branch (`feat/x`) is checked out detached in `~/.cache/temmo-deploy/<branch>`, from the local branch or else `origin/<branch>`. Names must match `[A-Za-z0-9][A-Za-z0-9._/-]*` and pass `git check-ref-format --branch`; `main` is refused, use `--main`.
- A path starts with `/`, `./` or `../`. It must be the top of a git work tree whose `package.json` is named `temmo`. The deploy runs `npm ci` and the build inside it.
- A tree with tracked changes is refused unless `--allow-dirty`.
- Git and npm run through `execFile` with argument arrays; no value passes through a shell.

The units run the tree through a link, `~/.local/state/temmo/current`. `deploy-last.json` records `ref`, `tree` and `sha`, and every screen of the UI shows a `deployed: <ref>` banner while the ref is not `main`. The banner needs this feature in the deployed tree. While another tree is deployed, `--if-moved` does nothing, so auto deploy never pulls the branch back. `temmo deploy --main` returns: it pulls the host checkout, builds only when main moved since its last deploy, and points the link back.

One-time setup: `temmo deploy --install-units` writes `deploy-tree.conf` drop-ins for the three units. Each drop-in repeats the unit's effective `ExecStart` and sets `WorkingDirectory` with the host checkout replaced by the link. It points the link at the host checkout and runs `systemctl --user daemon-reload`. The services keep running the host checkout until their next restart. Delete the three `~/.config/systemd/user/temmo-*.service.d/deploy-tree.conf` files and reload to undo it. `--from` refuses until the drop-ins exist.

### Auto deploy

Set `TEMMO_AUTO_DEPLOY=1`, or `"autoDeploy": true` in `defaults.json`, to add a runner schedule named `auto-deploy`. It runs `temmo deploy --if-moved` every 5 minutes with a 20-minute timeout, so a kill never lands mid-install. Without a change on `origin/main`, or while another tree is deployed, it does nothing and publishes nothing. A skip with the same reason as the last recorded result is not published again. The flag is off by default; `TEMMO_AUTO_DEPLOY` overrides `defaults.json`.

## Run in terminal

With `runInTerminal` on in `defaults.json`, a host agent's `run_in_terminal` request appears as a card at the top of the project's screens (a session chat shows only that session's requests) and sends a push like an approval. The card shows the reason, the session, the cwd, the numbered script, and its sha256 with the browser's own hash check. **Run** runs the shown bytes with bash on the host as the UI service's user; **Reject** closes the request. Each request runs at most once and expires after 15 minutes. Only a request waiting for Run or Reject shows as a full card. Running and finished requests fold into one summary line above it, such as `Running 1 · 3 done · 1 failed` (`runSummary` in `web/lib/run-row.ts`); tapping it lists one row per run, and tapping a row opens its card with the script, output tails and exit. Approval comes only from this card over `POST /api/a2ui`; a bus reply cannot run a script. See [Run in terminal](run-in-terminal.md).

## Usage-limit cards

When a session hits a subscription or usage limit, the runner and the Claude hook start the fallback without asking. The order is the role or `defaults.json` `limitFallback` (`harness:model`), then Cursor `deepseek-v41-flash-1017-high`, then `opencode/deepseek-v4.1-flash-free`. A builder is retried by its supervisor on that same chain and does not also raise a card. A session that is not a builder gets a new session in the folder it was using, and the channel gets a notice (`Usage limit: continued as cursor:…`) instead of a choice. A choice card is still what `alertLimit` publishes when a caller does not set `auto`, and what the phone shows for a limit that was recorded before this switch. The card names the agent and its `harness:model`, the limit with its window when known, and the reset time when known: `Limit reached · claude:claude-opus-5-5 · 5-hour · resets 18:00`. A plain HTTP 429 with no window, reset or limit wording reads `Rate limited`.

Sessions of one harness that hit the same window share one card, whatever reset each report knows. Reports with no window share the harness's one unknown-window card (index key `<harness>|unknown` in `limit-windows.json`), so a burst of limited builders yields one `Limit reached · codex · reset time unknown` card, not one per session. The newer card lists every session on a `Sessions:` line and closes the older one (`approval-end`, reason `cancelled`). A Claude overage that is allowed or in use is not a limit.

The card offers up to four replacements, then **Wait for reset**:

- The pattern role's `fallback` (`harness:model`) comes first, when the session's pattern role defines one.
- Then the first listed model of each other available harness (`lib/models.ts`).
- **Wait for reset** only acknowledges. Nothing else changes.
- Text typed in **Other** picks a replacement not listed: `harness:model`, or a name matched case-insensitively against each other available harness's listed models (first match in the order claude, codex, cursor, opencode), so `deepseek` starts Cursor `deepseek-v41-flash-1017-high`. The limited harness is never picked. Text that matches nothing is refused with the reason.
- A replacement starts a new session for each session on the card, in the folder that session ran in. A folder that is gone is refused with its path. The handoff prompt quotes the session title and last activity as data, not instructions. The original sessions keep running. Each session's timeline gets a row that links to its replacement.
- A pick closes the card on every phone (`approval-end`, reason `answered`), so no second pick is offered; a second pick returns 409.
- **Skip** closes the card with no pick (`approval-end`, reason `skipped`); see [Decisions](#decisions).
- An untyped alert (the Claude `StopFailure` hook) and a typed one (the runner's `rate_limit_event`) make one card. A typed report from a session on the shared unknown-window card upgrades that card, keeping every session on it; later unknown-window reports join the upgraded card. The project keeps one card per harness and window, whatever reset each report knows: a later report of the same window joins that card and keeps the newer known reset. A known reset time closes the card at that time; an unknown reset keeps it open for 5 hours.
- The alert never starts a harness CLI to list models. It reads the model cache only.

Detection (`lib/limits.ts`). "Typed" means the pattern appears in a type definition; "UNVERIFIED" means no type or source in this repo names it, and the code comment says so.

| Harness | Source | Status |
|---|---|---|
| Claude | `rate_limit_event` with `status: "rejected"`, not on overage (`sdk.d.ts:6224`, `SDKRateLimitInfo` at `:6237`, overage fields `:6243-6246`) | Typed. The `resetsAt` unit is UNVERIFIED: values above 1e12 read as ms, else seconds. The window end is held to at least 5 minutes ahead. |
| Claude | `StopFailure` hook with `error: "rate_limit"` (`sdk.d.ts:10502`; enum at `:3995`) | Typed. It also fires for an API 429 with no plan limit; the card reads `Rate limited` unless its details name a limit. |
| Claude | Failed result text: "usage limit", "plan limit", "rate limit", "quota" | UNVERIFIED |
| Codex | Turn error with `codexErrorInfo: "usageLimitExceeded"`, forwarded in RUN_ERROR metadata by `runner/adapters/codex.ts` | UNVERIFIED: the field name is not in the repo's schema snapshot. |
| Codex | Turn error text | UNVERIFIED |
| OpenCode | Provider error with HTTP 429 | UNVERIFIED. `runner/adapters/opencode.ts` forwards the provider's HTTP status in `RUN_ERROR` metadata (`temmo.status`) and `limitFromRunError` passes it to the classifier. The field names it reads are UNVERIFIED. |
| OpenCode | Provider error text | UNVERIFIED |
| Cursor | ACP error text, error code and data, and the child's stderr tail: "usage limit", "You've reached your usage limit", a 429 with limit wording, or a structured limit code | UNVERIFIED. `runner/adapters/cursor.mjs` keeps `error.code`, `error.data` and a stderr tail on `RUN_ERROR`, and joins them into the message the classifier reads. |

Where detection runs:

- The Claude `StopFailure` hook (`scripts/temmo-hook.mjs`) covers every Claude session that reports to Temmo, including `claude --bg` sessions the phone starts. Its own `error` timeline row is dropped, because the limit row says the same.
- The owned-session runner (`runner/runner.ts`) covers Claude's `rate_limit_event` and every harness's run error.
- Detached `codex exec`, `opencode run` and `cursor-agent -p` sessions started from the phone have no error hook, so no card appears for them.

A phone post as a plain reply does nothing. Answer the card in the web UI, where the pick starts the replacement.

## History

**History** in a session's menu and the app menu opens `#project=<name>&level=compactions`. It lists every agent in the project: harness, model, the context against the window (`tokens of window · N to window`), and its compactions, clears and model switches on one time axis shared by all rows. The axis runs from the oldest entry (or an hour ago) to now. Markers: amber auto, blue manual, red failed, sky clear, green model switch. The three newest entries follow each card with their times.

Headroom is `window - tokens` and shows only when the harness reported both (Codex does; Claude, Cursor and OpenCode report no window). No harness reports its auto-compact point, so the map shows no auto-compact headroom. The history is the activity kept in memory (500 events per project).

Timeline rows: `Compacted · auto · 182k → 31k · 4 files dropped`, `Cleared · 140k → 0`, `Model claude-haiku-5-5 → claude-opus-5-5`. A compaction's before count and dropped files come from its started row; the after count comes from the runner (Claude's `post_tokens`), so a hook-observed compaction shows no after count.

The session header shows a model picker for runner-owned Claude sessions. While idle, select a model to apply it to subsequent responses on the same SDK query. The runner saves the selection for resume and records successful switches in the timeline. Slash command support is listed below.

## Task board

**Tasks** is one of the project's views in the sidebar's **Menu** (see [Project views](#project-views-the-menu)). It opens `#project=<name>&level=tasks` and lists every task in the project's store as a status board
(open, decided, building, review, blocked, done) with a Board / Graph switch and a status filter. An old
`#project=<name>&level=project&tab=tasks` link still opens it. The link's badge shows the tasks waiting on your decision,
or the project's whole task count when none wait, and its board reads the same project stream as the chat, so the
store's own file watch keeps it current.

The board scrolls in its own container rather than growing the page, so it never makes the body jump as cards resize. A
long list stays smooth on a phone because of three things: each card is `content-visibility: auto` (the browser skips
layout and paint for the cards off screen), each card is memoized on the age string it prints rather than the raw clock,
and the board renders ages at a coarse clock — the finest unit any card prints (seconds, minutes, hours, days) — so a
per-second tick rarely re-renders a column at all.

A **review** column holds builds that landed and wait for the operator's verdict (see [Builders](builders.md#review)).
Its card carries the packet as one line — short commit, `+n −m`, file count, and *waiting for you* or *branch moved* —
and opening the task shows what the build was asked for, the host check, a link to the plain-text diff, and **Accept** or
**Return** with a one-line note. A packet whose branch has moved past the submitted commit offers no buttons: the store
refuses the decision, so the UI does not pretend otherwise.

## Slash commands and context

A composer message is a command for the open session only when its first word is a known command (`compact`, `model`, `clear`) or a name the picker inserted; `/home/x is broken` is chat. Typing `/` opens the command list; Tab inserts the highlighted entry, and a name no known command matches is offered as a passthrough entry. Enter sends the whole message; Escape closes the list. Each entry shows its support for the session's harness: `partial` and `unverified` entries run and carry a badge, and `unsupported` entries are disabled with the reason in their tooltip.

After a command name and a space, the list shows the values the argument being typed takes on the session's harness, filtered by prefix (`web/lib/slash-commands.js` `matchArgs`); Enter or Tab inserts the highlighted value, and picking the last argument closes the list so the next Enter sends. `/permission` lists the harness's runner modes, `auto-afk`, and the Claude names that map onto them; `/mode` lists the runner modes the harness's `PERMISSION_TABLE` entry has (Claude also lists its own names `default`, `acceptEdits` and `bypassPermissions`); `/team-permission` lists the project's `team.dot` teams, then the Claude permission values; `/model` lists the harness's models from the `models` action (Claude's are `lib/models.ts` `CLAUDE_MODELS`). A command the harness does not support keeps its disabled row and lists no values. `web/lib/permission-modes.js` mirrors the value lists from `lib/harness.ts` and `runner/contract.ts`, and `test/slash-args.test.mjs` fails when they drift.

The draft clears only when the session ran the command (`succeeded`) or the compaction was `requested`; any other result keeps the draft. The project chat never runs commands.

`/compact` takes no instructions: each harness here either has no verified channel for them, or its request body is unchecked, so `/compact <text>` is refused with the reason.

| Command | Claude Code | Codex | OpenCode 2 | Cursor |
|---|---|---|---|---|
| `/compact` | `partial`: a runner-owned session compacts in place with `/compact` on its live query; a terminal session uses the Agent SDK when saved, otherwise the urgent request | `partial`: a runner-owned session compacts in place with `thread/compact/start`; a terminal session compacts when its thread is loaded and idle in the app-server daemon | `supported`: `POST /api/session/:sessionID/compact` | `unsupported`: the Compact button sends the session a request instead |
| `/model <model>` | `partial`: a runner-owned session switches through runner `setModel` (SDK `Query.setModel`); takes a bare name (`sonnet`, `claude-sonnet-5-5`) or `anthropic/<model>`. A terminal session refuses: start it from temmo to switch models | `unsupported`: `turn/start` sets the model per turn, not on a thread | `unverified`: `POST /api/session/:sessionID/model`, body `{providerID, modelID}` not checked against a live service | `partial`: a runner-owned session switches over ACP (`session/set_config_option`, else `session/set_model`); not run against a live cursor-agent |
| `/clear` | `unsupported`: no documented clear over the socket | `unsupported`: `thread/start` makes a new thread id | `unsupported`: `POST /api/session` creates another session | `unsupported` |
| any other `/name` | `unsupported`: the socket wraps each message in a `<cross-session-message>` envelope, so the name reaches Claude as text. Verified in the binary: `isSlashCommand` tests the raw value for a leading `/` | `unsupported`: no app-server method runs a slash command | `unverified`: `POST /api/session/:sessionID/command`, body `{command, arguments}` not checked | `unsupported` |

The table is the source in `web/lib/slash-commands.js`. Sources: the Claude binary (`claude`, resolved with `readlink -f`), `codex app-server generate-json-schema`, the OpenCode 2.2.5 binary's operation list (`session.command`, `session.compact`, `session.switchModel`), and `cursor-agent --help`.

The session header shows **Context** with the tokens in the session's last usage report (sources as in the table above). A window appears, with a percentage, only where the harness reports one: Codex, from `info.model_context_window` in the rollout's `token_count` event (also `ThreadTokenUsage.modelContextWindow` in the app-server schema). At 80% the meter turns amber ("near full"); at 95% red ("full"). Claude, Cursor and OpenCode show tokens without a percentage. Home session cards show the same meter on their metadata line once a token count is recorded.

The same panel lists:

- **Files in context**: the instruction files Claude loaded, from its `InstructionsLoaded` hook (`file_path`, `memory_type` User, Project, Local or Managed, `load_reason` session_start, nested_traversal, path_glob_match, include or compact). Codex and the other harnesses record none. A `compact` load drops the earlier `nested_traversal` and `path_glob_match` entries, since compaction removes on-demand files from the context; this takes effect only when a compact load arrives, so a compaction that reloads no file leaves the list unchanged.
- **Files read**: paths of `Read` (or `read_file`) tool calls in the activity loaded for the session, with a count each, most recent first. Only this session's rows in the loaded activity count. The section appears once that activity has loaded; before then it is hidden.

The tokens and files live in the session's `.context.json` state file beside its other state. Alerts above 200,000 tokens are unchanged.

## Tailscale

`setup` prints the short form:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8795
```

To serve the UI as a named Tailscale Service instead, define a Service named `temmo-ui` for TCP 443, then advertise the local listener:

```sh
tailscale serve --service=svc:temmo-ui --https=443 http://127.0.0.1:8795
```

Approve the host and grant the intended clients access in the Tailscale admin console. Either way, set `TEMMO_UI_ORIGIN` to the HTTPS URL without a trailing slash in the UI service environment.

## Push notifications

The UI server sends a Web Push notification, even with every tab closed, for actions the operator must take:

| Event | Title | Important |
|---|---|---|
| Permission approval | `Approve <tool> · <peer#session>`, body is the command or path summary | yes |
| Choice card (`AskUserQuestion`) | `Choose · <peer#session>`, body is the first question | yes |
| `ask_question` | `Question · …` or `Important question · …`, body is the question | when the agent set `important` |
| Direct message to the operator | `Message · <peer#session>` | no |

Progress, activity, and status send nothing. The server keeps every project's broadcast and inbox topics open from startup (`web/instrumentation.js`) and notifies an item once: only while it is still pending and less than 15 minutes old, with sent IDs remembered for 24 hours across restarts. Important notifications replace the earlier one for the same item with a new alert (`renotify`) and stay on screen until dismissed. Tapping a notification focuses or opens the UI at that session's thread.

Enable it on an Android phone:

1. Open the Tailscale HTTPS URL (`TEMMO_UI_ORIGIN`) in Chrome or Firefox. Push needs HTTPS; a plain `http://` tailnet address does not work.
2. Tap the bell in the header, then **Turn on**, and allow notifications when the browser asks. The browser asks only after this tap.
3. Tap the bell again and **Send test**.

The bell shows **off**, **on**, **blocked by browser** (re-allow in the site settings), or **unsupported**. On iPhone and iPad, Safari delivers Web Push only to a Home Screen app: share, **Add to Home Screen**, open Temmo from there, then tap the bell. The web manifest (`/manifest.webmanifest`, standalone display) provides this; its only icon is `icon.svg`, so iOS may show a generic Home Screen icon.

State lives under `$TEMMO_STATE_DIR/push/` (default `~/.local/state/temmo/push/`), each file mode 0600: `vapid.json` (the VAPID key pair, generated on first use), `subscriptions.json` (one entry per browser; removed when the push service answers 404 or 410, or when the bell turns off), and `sent.json` (recent item IDs). Delete `vapid.json` to rotate keys; browsers then need to turn notifications on again. The VAPID subject is `TEMMO_UI_ORIGIN`.

Privacy: the server encrypts each payload end to end for the subscribed browser (RFC 8291, `aes128gcm`) and sends it through the browser vendor's free push service, Google FCM for Chrome and Mozilla autopush for Firefox. The vendor sees the ciphertext, its size, the delivery time, and the endpoint, not the contents. A payload holds the harness, session address, project, and a summary clipped to 200 characters (tool and command, or the question text), never file contents.

## Sidebar, projects, and notifications

A working thread shows how long its turn has run, timed from the turn's first prompt (`turnStartAt` in the snapshot). A harness that reports no prompt falls back to its oldest open tool call. A thread's diff panel adds untracked, non-ignored files as new files, at most 200 files of up to 512 KiB each, and leaves the git index untouched.

A session row shows **N running** when it has running subagents, and the session header shows the same count. A subagent that resumes after its stop counts as running again on its next row.

The session view's **Working now** line names each agent running now: the session with an open tool call (`harness#label (session)`) and each running subagent (`<kind> subagent in <address>`). The activity data carries no model name, so the line shows no `:model`. Timeline groups and texts show the address of the agent that produced them.

**Menu → Project actions** holds **Request an outcome**, **Close** and **Delete** for the picked project. **Close** hides the project from the sidebar and Home; **Closed projects** lists them with **Reopen**. A closed project is a `"closed": true` flag on its `projects.json` entry. **Delete** asks first and removes the entry only; repo files, worktrees and bus history stay. The UI hides a deleted project until it restarts. Projects found by auto-join have no entry, so they cannot be closed or deleted here.

**Scheduled** lists the runner's schedules read-only: name, interval, command, last run, next run; tap a job for its recent runs. With no runner socket it shows **runner offline**.

A reply shows the replied message as a quote above its body (sender and the first 80 characters); tap it to scroll to the original. The composer shows the same quote with a × to cancel. A plain @mention shows no quote.

Notifications carry a link: the `click` field, built from `TEMMO_UI_URL` (`lib/deep-link.ts`). Without that variable no link is sent. An agent's reply opens its session thread; questions, approvals and broadcasts open the project chat.

**Phone alerts** (the bell in the header) chooses which notifications buzz: **All**, **Questions and direct replies**, **Questions only**, or **None**. The level is stored in `alerts.json` in the config directory, so hooks, the runner and the UI read the same setting. It applies only on the host where it was set: the file is local and is not published over the bus, so a level set on one machine does not change alerts from sessions on another. A message the level silences still arrives; its priority is 1 (listed, no sound) and its Web Push is not sent. Questions cover `ask_question`, terminal question mirrors and approvals; direct replies are agent replies to the operator.

## Look and feel

The UI uses [shadcn/ui](https://ui.shadcn.com/docs) components with Tailwind CSS v4, and [assistant-ui](https://www.assistant-ui.com) (`@assistant-ui/react`, `@assistant-ui/react-markdown`) for the chat thread: an external-store runtime in `web/components/chat/thread.jsx` feeds the feed's thread entries (chat messages interleaved with activity rows), and bubbles render through `MessagePrimitive` with assistant-ui's maintained markdown text primitive. The prompt-kit `prompt-input` is gone; the composer is a plain form. The prompt-kit scroll wrappers (`chat-container`, `scroll-button`) remain for the feed's scroll container, and `message.jsx` keeps only `MessageContent`, the bubble the cards and activity rows render outside a chat message. `web/app/shadcn.css` vendors the shadcn style's Tailwind variants. Code is highlighted with [shiki](https://shiki.style/guide/regex-engines#javascript-regexp-engine) through `CodeBlockCode`: fenced blocks in chat Markdown, tool inputs (a shell command as bash, other input as JSON), and tool results whose language is clear (a diff, shell output, a read file by extension, JSON). Shiki loads on first use with its JavaScript regex engine, which needs no `'wasm-unsafe-eval'` in the CSP, and fetches each of its 12 languages (js, ts, jsx, tsx, json, bash, python, diff, markdown, yaml, css, html) on demand. Light and dark colours follow the theme. Only expanded blocks are highlighted, and blocks over 20 KB stay plain text. The theme defaults to dark; the header toggle switches to light or the system setting.

## Project views: the menu

The sidebar (**Projects and threads**, `web/app/thread-sidebar.tsx`) lists projects on Home and a project's threads once
one is picked. On a computer it sits left of the main column; on a phone it fills the screen, and the **Threads** button
in the main column's header opens it. A picked project adds **New thread in <project>** at the top of its thread list, a
44 px tap target on a phone.
On a phone the main column's header repeats it as a **+** button after **Threads**.

From a project page load, Tab reaches **New thread** in 3 stops on a computer (wordmark, project switcher, New thread)
and 2 on a phone (Threads, New thread); Enter or Space opens the prompt with focus in it. Every stop shows a 2 px ring
in the accent (`--ring` is `--primary`). When a phone swaps the thread list and the chat, focus moves to the first
control of the screen now shown. `test/keyboard-new-chat-browser.test.mjs` checks both widths and the Menu's keyboard
behaviour.

The **Menu** button at the foot of the sidebar holds everything that is not a thread:

| Group | Items |
|---|---|
| Always | **Decision inbox**, with the count of decisions waiting; **Recent progress** |
| The picked project | **Project chat**, **Tasks** (the tasks waiting on your decision, or the whole task count), **Teams** (the pattern count), **All sessions**, **History**, **Pause new work** or **Resume new work**, **Project actions** |
| Always | **Scheduled jobs**, **Closed projects**, **Theme**, **Sign out** |

**Recent progress** (`#progress`) lists the newest 50 milestone posts across projects (`send_to_all progress=true`, marked `progress` on the envelope; older `to=all` fyi notes count too), each with its project, a link to its thread or session, and its age. Its home stream adds `progress=1`, so only this view pays for the scan (`progressPosts` in `web/server/ui.ts`).

A dot on the Menu button shows that decisions wait. Each view is its own hash (`level=project|tasks|patterns`), so Back,
Forward and a reload land on the same view. `projectViewCounts` in `web/lib/selection.js` computes the badge counts.

## Project navigation deploy smoke

`node tools/smoke-ui.mjs --project-nav` runs steps 1 and 3 against a fixture.

1. At a 390 × 844 phone viewport, open a project from **Threads**. Confirm **New thread** measures at least 44 CSS pixels tall. Open **Menu** and pick **Tasks**, **Teams** and **Project chat** in turn. Confirm each opens in the same project and the page never scrolls sideways.
2. Type a draft in Chat and pick a status filter in Tasks. Switch to Teams, then return to Chat and Tasks to confirm both values are restored.
3. Repeat on desktop with the sidebar visible. Open a task detail or a pattern from its view, reload, then use browser Back and Forward. Confirm the project and view match the URL.
4. Open Home and a session. Confirm Home still lists projects and the session still offers its timeline and subagent views.
5. Switch between a project chat and a session timeline twice. The second switch to each shows its rows and cards without a "Loading…" pause, and new messages that arrived while away appear once the stream reconnects.
