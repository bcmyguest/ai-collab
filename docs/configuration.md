# Configuration

Configuration lives in `${XDG_CONFIG_HOME:-~/.config}/temmo/`. Keep the token and local configuration outside the repository. Environment settings can also activate the CLI or override project settings.

## Auto-join every repo (defaults.json)

`defaults.json` holds the shared keys. [`setup`](quick-start.md) writes it; with your own bus or ntfy server, write it by hand:

```json
{ "url": "http://127.0.0.1:8794", "tokenFile": "/absolute/path/to/private/bus/token", "peers": "claude,codex,cursor" }
```

`defaults.json` also takes `"codeMode": false` to turn native code mode off for every session temmo starts (default on; see [Code mode](code-mode.md)). `"limitFallback": "harness:model"` is the replacement a usage limit starts without asking (default Cursor DeepSeek). A builder whose Codex run hits its limit retries with it, then Cursor DeepSeek, then `opencode:opencode/deepseek-v4.1-flash-free`, then the first listed model of each other installed harness ([Builders](builders.md)). A session that is not a builder starts the same chain in place and does not raise a choice card. A pattern role continues inside its run instead: `"fallbacks": ["harness:model", ...]` is the chain after the role's own `fallback` attribute, tried in order when the role's session cannot start, its turn errors or hits a usage limit, or its session is gone for `"patternOfflineMinutes"` (default 10). A live role idle with no handoff for `"patternIdleHours"` (default 6), or gone that long, fails its run ([Teams and patterns](teams.md#enforcement)). `"readsThroughRunCode": true` makes agents batch the temmo read tools through `run_code` instead of calling them one by one, and makes the CLI read commands exit 3 with the `run_code` program for an agent session; `TEMMO_DIRECT_READS=1` bypasses this machine default for CLI reads. New sessions launched by chat tags require code reads (see [Code mode](code-mode.md#run_code)). `"startPlace": "folder" | "worktree" | "openshell"` is where a session starts when the caller names no place (default `openshell`; a harness that cannot run in OpenShell gets the folder; see [Start a session from the phone](phone-ui.md#start-a-session-from-the-phone)). `"hostCheckout": "/abs/path"` names the host's temmo checkout that `temmo deploy`, landing and prune use (`TEMMO_HOST_CHECKOUT` wins over it; default `~/ai-collab`; see [Rename](rename.md#the-host-checkout)). `"runInTerminal": true` turns on the host-only `run_in_terminal` MCP tool and its UI card (default off; see [Run in terminal](run-in-terminal.md)). `"diskMinFreeGB": N` is the free space below which the scheduled disk-full guard prunes docker's build cache and unused images older than 24 h, then alerts the operator with ranked delete options if still low (default 50; `"diskAutoPrune": false` skips the prune; `"diskGuardPath"` picks the filesystem, default HOME; see [Builders](builders.md#disk-full-guard)). `"maxSandboxes": N` caps the OpenShell sandboxes on the machine (default 6). It counts every sandbox `openshell sandbox list` shows except `run_code`'s shared `temmo-code` and its per-call `aic-ro-*` read sandboxes, which are short-lived tool plumbing. At the cap, `builder start` and a runner OpenShell start that would add a sandbox are refused with an error naming the running sandboxes, and a sandboxed schedule tick is skipped with the reason in its log ([Scheduled workflows](owned-sessions-contract.md#scheduled-workflows)).

`"factory": true` turns on the scheduled factory tick (`runner/factory-tick.mjs`): the merge sweep and the factory pattern run. Off by default; see [Factory](teams.md#merge-policy).

`"claudePermissionMode"` sets Claude Code's `--permission-mode` for sessions temmo starts: `auto` (the default), `acceptEdits`, `default`, `bypassPermissions`, `dontAsk` or `plan`, `auto-afk` (`default` while AFK mode is `on`, no flag otherwise), or `inherit` (no flag, so the user's Claude settings apply). A Plan start keeps its own `--permission-mode plan`. A Claude start in OpenShell passes `bypassPermissions`, as the runner runs every OpenShell session full-access. A runner-owned Claude session takes the value when its caller names no mode. `dontAsk` and `plan` refuse that start, since the runner has no such mode; a setting that passes no flag keeps the runner's `auto` default. Any other value refuses the start and lists the valid values. Builders run in their sandboxes with their own flags and ignore this key. Team and pattern runs take their `team.dot` `permission` attribute, else `auto`; a per-launch value (`temmo team start --permission`, a phone start's `permission`) replaces `claudePermissionMode` for that launch, and `/permission` stores the next start's value ([Teams](teams.md#teams), [Phone UI](phone-ui.md)).

`"otlpEndpoint"` is the OTLP/HTTP traces URL every Cursor run reports to (default `http://localhost:6006/v1/traces`, the local Phoenix); `"off"` or `false` turns the traces off. With no `defaults.json` nothing is exported. See [Cursor traces](code-mode.md#cursor-traces).

The [session-end reflector](harness-improvement.md) is on by default: `"reflect": false` stops its sweep, `"reflectModel": "harness:model"` picks the cheap model that writes the lessons (default Cursor DeepSeek), and `"reflectEveryMinutes": N` sets the sweep interval (default 15, max 1440).

`"workflowEngine": "dbos"` runs the runner's durable workflows on DBOS Transact over Postgres instead of the SQLite log (default `"sqlite"`); see [DBOS workflow engine](#dbos-workflow-engine).

A session in a git repo without a `projects.json` entry then joins under a project ID made from the origin’s repository name and a hash of its host and repository path. Repos without an origin use their main checkout’s folder name. An empty `.temmo-off` file in the repo root keeps that repo out. The first session records the repo in `$TEMMO_STATE_DIR/auto-projects/`, and the UI adds it within 10 seconds. The runner reads projects only at startup, so `spawn_agent` and `temmo spawn` in a new repo answer "Unknown project" until the next `temmo deploy` restarts it. Checkouts with the same origin share one project.

### Concurrency

`"concurrency"` in `defaults.json` sets how much runs at once. Every key is optional, and a missing key keeps the behaviour from before the key existed:

| Key | Default | Meaning |
|---|---|---|
| `factoryRuns` | `1` | factory runs unsettled at once (1 to 8) |
| `teamRuns` | `null` (no cap) | team runs unsettled at once in a project (1 to 32) |
| `lanes` | `3` | feature lanes in one factory run (1 to 8) |
| `starts` | `{}` | live sessions per `"harness"` or `"harness:model"`, e.g. `{"claude:claude-opus-5-5": 2}` (1 to 32 each) |

A value out of range or of the wrong type falls back to its default, so a typo never widens a limit. The menu's **Concurrency limits** sheet shows each value, whether it came from `defaults.json`, the `"fallbacks"` chain, the fixed spawn caps (4 live children per session, 2 levels deep), and every value it could not use (`lib/concurrency.ts`). How the runner applies each limit:

- `factoryRuns`: the factory tick (`lib/factory-tick.ts`) starts a new run while fewer than this many are running or suspended. Runs share one backlog; a lane takes a task with a claim (`task_update owner=you status=building`, `lib/tasks.ts` `claimTask`), and a second claim on a held task is refused, so two runs never build the same task. The Patterns page shows two or more running runs side by side.
- `teamRuns`: the runner refuses a new top-level team run with 429 while this many are unsettled in the project. A child run started by a call role belongs to its parent and does not count.
- `lanes`: the factory's `lane` and `feature` roles take this count, whatever the team file says.
- `starts`: a session start that would pass a `"harness"` or `"harness:model"` limit waits in the durable start queue (`lib/start-queue.ts`) instead of failing. It runs when a live session of that harness or model ends, oldest first, and a later start on the same key waits behind it. Each waiting start is a `start-queue` workflow on the runner's engine, so it keeps its place across a runner restart. `POST /v1/sessions` answers 202 `{status: "queued", queueId}`; `spawn_agent` answers `queued`, and the child keeps one of its parent's 4 child slots while it waits. A team role's start waits inside its run, so a role never fails on a limit. The Concurrency limits sheet lists the waiting starts, and **Cancel** removes one (`DELETE /api/start-queue?id=`). Only runner-owned sessions count; a builder or a builder continuation counts but never waits. A runner restart while a team role waits still fails that run, as a restart during any role start does; its queued start is then skipped.

**Edit limits** on the sheet opens a form that saves through `PUT /api/concurrency`. The route takes the same checks as the operator's other writes (GitHub sign-in when it is on, same origin, JSON, refused in hosted mode); agents have no tool for it. The value must parse with no problem, or the write is refused with each problem listed and `defaults.json` is left as it was. A valid write copies `defaults.json` to `defaults.json.bak-<unix seconds>`, then replaces only the `"concurrency"` key through a temp file and a rename under the file's lock. A `defaults.json` that is not a JSON object is refused rather than rewritten. `"fallbacks"` stays a hand edit.

## Per-workspace settings (projects.json)

`projects.json` enables the hooks for listed workspaces:

```json
[
  {
    "root": "/absolute/path/to/project",
    "project": "demo",
    "url": "http://127.0.0.1:8794",
    "tokenFile": "/absolute/path/to/private/bus/token",
    "peers": "claude,codex,cursor"
  }
]
```

An entry may also set `afkWaitSeconds` and `"activity": "off"` (see the table below).

A `teams` map on an entry names mixed-agent teams for that project: keys are 1–24 character names (`a-z`, `0-9`, single hyphens); values are arrays of members `harness` or `harness:model` (models use the same allowlists as phone starts). Global defaults live in `~/.config/temmo/teams.json`; a project name overrides the global roster. See [Phone UI](phone-ui.md#teams).

## Personal sandbox web hosts (sandbox-hosts.json)

OpenShell sandboxes only reach hosts listed in their network policy. Extra HTTPS sites you want every sandbox to reach (docs, internal APIs, model gateways) live in `~/.config/temmo/sandbox-hosts.json`, separate from `defaults.json` so regenerating policy never overwrites your edits:

```json
{ "hosts": ["docs.example.com", "api.example.com:8443"] }
```

Each entry is a hostname, or `hostname:port` (default port 443). `temmo sandbox-hosts list|add|remove` edits the file; you can also edit it by hand. Policy generation merges the list into a `personal` network rule for the harness binaries and the usual install tools. The next sandbox create, reuse (`ensureSandbox`), or deploy (`reapplyPolicy`) applies it with `policy set`. That rewrite replaces the live OpenShell policy from this file plus the built-in rules; it does not write `sandbox-hosts.json`.

Hooks use the most specific configured workspace and assign a peer name from the harness.

## Sessions and routing

Each session gets a separate inbox cursor and a stable, short sender label derived from its harness session ID. The raw ID stays local. The session hook supplies the exact CLI prefix for sending replies, and the CLI attaches the label to the message. Direct messages to a harness name reach sessions sharing that name. Use `peer#session-label` to target one session. This routing uses the shared topics and does not define separate access permissions.

Cursor shell commands use the conversation identity exported by Cursor, so `temmo send` automatically identifies the session within a configured workspace.

## Environment variables

Each variable is read as `TEMMO_<name>` first, then as the pre-rename `AI_COLLAB_<name>` ([Rename from ai-collab](rename.md)).

| Variable | Default | Meaning |
|---|---|---|
| `TEMMO_PROJECT` | (required) | Project scope. 1-24 chars of `a-z 0-9` and single hyphens. Topics are scoped by it. |
| `TEMMO_PEER` | Harness name in configured hooks | This agent's peer name. Same rules as the project name, and not `all`. |
| `TEMMO_URL` | `http://127.0.0.1:8794` | Base URL of the message bus (or your own ntfy server). Must be http(s). |
| `TEMMO_TOKEN` | unset | Sent as `Authorization: Bearer <token>` when set. |
| `TEMMO_PEERS` | unset | Shared, comma-separated peer list, e.g. `alice,bob,carol`. Used for `peers` and to reject `send` to unknown names. Same value on every machine. There is no network discovery. |
| `TEMMO_TIMEOUT_MS` | `2000` | Per-request timeout (200-15000). |
| `TEMMO_POLL_INTERVAL_MS` | `10000` | Minimum gap between inbox reads for the throttled events. |
| `TEMMO_DISPATCH` | on | `off` stops the UI server's dispatcher, which pushes messages into idle Codex and OpenCode sessions ([Waking idle sessions](messaging.md#waking-idle-sessions)). |
| `TEMMO_WAITER_MAX_S` | `3300` | Seconds a Claude asyncRewake waiter streams before it exits quietly; the next hook event re-arms it. |
| `TEMMO_STATE_DIR` | `$XDG_STATE_HOME/temmo` or `~/.local/state/temmo` | Cursors, dedup ids, and the lock directory. |
| `TEMMO_AFK_WAIT_S` | `600` (or `afkWaitSeconds` in `projects.json`) | How long the Stop hook waits for operator messages in AFK mode `on`, after the agent asks with `ask_question` or `wait_for_operator` (0-86400). |
| `TEMMO_STOP_CAP` | `5` | Consecutive Stop continuations for messages before the agent is let stop (0-50). |
| `TEMMO_STOP_POLL_MS` | `5000` | First retry delay when the Stop hook's bus stream fails; doubles to 60 s. |
| `TEMMO_IMPORTANT_MAX_S` | `86400` | Oldest important question the Stop hook still holds for. |
| `TEMMO_ACTIVITY` | `on` (or `"activity": "off"` in `projects.json`) | `off`, `0`, `false`, or `no` stops hooks from publishing [activity](activity.md). The environment overrides `projects.json`. |
| `TEMMO_APPROVAL_S` | `540` | How long a permission hook waits for the phone in AFK mode (0-570; 0 turns [phone approvals](approvals.md#phone-approvals) off). The hooks are registered with a 600-second timeout. |
| `TEMMO_TEAM_AUTHOR_MODEL` | `cursor:deepseek-v41-flash-1017-high` | `harness[:model]` of the writing agent that drafts `team.dot` from a [describe-a-team](teams.md#describe-a-team-in-words) request in the UI. |
| `TEMMO_REFLECT` | `defaults.json` `reflect` (on) | `off`, `0`, `false`, or `no` stops the runner's [session-end reflector](harness-improvement.md) sweep. Overrides `defaults.json`. |
| `TEMMO_REFLECT_MODEL` | `defaults.json` `reflectModel`, else `cursor:deepseek-v41-flash-1017-high` | `harness[:model]` of the cheap model that turns a finished session's digest into [harness lessons](harness-improvement.md). |
| `TEMMO_PI_APPROVALS` | set by the runner | `1` makes the pi extension ask before `bash`, `edit` and `write`; the runner answers by the session's permission mode ([pi](pi.md#approvals)). pi sessions default to `supervised`; in OpenShell they default to `full-access`. |
| `TEMMO_PI_TREE` | the package holding `pi` on `PATH`, else the global one beside the runner's node | The pi 1.7 package dir uploaded into an OpenShell sandbox ([pi](pi.md#openshell)). |
| `TEMMO_ALLOW_HOST_AGENT` | unset | `1` lets temmo run an agent harness with approvals off on the host: a schedule or `job run` command with `--force`, `--yolo`, `--sandbox disabled`, `--dangerously-*` (not Codex's `--dangerously-bypass-hook-trust`), `--permission-mode bypassPermissions` or OpenCode `--auto`, and a runner `full-access` session outside OpenShell. Unset, each is refused with an error that names the flag (`lib/agent-guard.ts`). |
| `TEMMO_OTLP_ENDPOINT` | `defaults.json` `otlpEndpoint` | OTLP/HTTP traces URL for Cursor runs; `off` turns them off. Overrides `defaults.json`. |
| `TEMMO_STALL_MS` | `1800000` (30 min) | A runner-owned turn with no adapter event for this long is reported once per stall: to its parent session, or, without a parent, to the project channel as `temmo: stalled turn` with the `temmo interrupt <address>` command. The channel post mentions no session, so it wakes none. Any new event re-arms it. |
| `TEMMO_PARENT` | unset | Address (`peer#label`) of the agent that started this one; see [Agents starting agents](messaging.md#agents-starting-agents). A session with it set takes its harness name as its peer and ignores an inherited `TEMMO_SESSION`. |

Invalid values disable the plugin and say why (`temmo peers` prints the reason).

## DBOS workflow engine

`lib/workflows.ts` opens the runner's workflows on the engine `TEMMO_WORKFLOW_ENGINE` names, else `defaults.json` `workflowEngine`, else `sqlite`. With `dbos`, `temmo postgres up` starts the loopback Postgres container (`deploy/postgres/compose.yaml`); the password lives in `${XDG_CONFIG_HOME:-~/.config}/temmo/pg-password` (0600).

| Variable | Default | Meaning |
|---|---|---|
| `TEMMO_WORKFLOW_ENGINE` | `defaults.json` `workflowEngine`, else `sqlite` | `sqlite` or `dbos`. |
| `TEMMO_PG_HOST`, `TEMMO_PG_PORT` | `127.0.0.1`, `5432` | Postgres address. |
| `TEMMO_PG_DATABASE` | `ai_collab` | System database. The DBOS tests use `ai_collab_test` and refuse to run against `ai_collab`. |
| `TEMMO_PG_PASSWORD_FILE` | `<config dir>/pg-password` | Password file. |
| `TEMMO_DBOS_VERSION_GUARD` | `refuse` | Boot check for PENDING runs of the runner's workflows recorded under another `applicationVersion`, which DBOS never recovers: `refuse` fails the boot and lists every such run, `drain` cancels them and boots, `off` skips the check (the test suite sets it). |

DBOS replays a PENDING run against its recorded operations by position and recovers only runs recorded under the current `applicationVersion` (`DBOS_APP_VERSION` in `lib/workflows.ts`, `temmo-1`). A change to a workflow's sequence of steps, receives or sleeps must bump that constant; `test/dbos-step-sequences.test.mjs` fails until the bump and a new entry in `test/golden/dbos-step-sequences.json`. Deploy a bump only after the old runs drain.

The engine reads DBOS's own tables in four places, because the public API has no equivalent that is safe inside a workflow: `pendingCount` and `drain` read `dbos.notifications`, the send dedupe probe matches `dbos.notifications.message_uuid` (`<key>::<destination>`) so a key spent toward one workflow is spent for all, like the SQLite log, and the prior-step lookup reads `dbos.operation_outputs` to detect cut steps and set `replaying`. The boot version guard reads and drains `dbos.workflow_status`. These reads depend on the 5.7.0 schema; `package.json` pins `@dbos-inc/dbos-sdk` to exactly `5.7.0`, so an SDK upgrade must recheck them. The engine also imports `runWithTopContext` from the SDK's `internal/context` to start a workflow from inside another one as an independent run.

A graceful close (a runner restart) aborts every run's signal; a run that unwinds on it stays PENDING with its current step cut, and the next boot recovers it and answers the cut step with its `onCut`, as on the SQLite log. A run whose prior-step record cannot be read after 5 attempts stays PENDING untouched until the next boot.

The UI server reads its own variables; see [Phone UI](phone-ui.md#ui-settings) and [wake settings](phone-ui.md#wake-compact-and-context-alerts).

## Bus store

`temmo-bus` keeps events and attachment metadata in Postgres: schema `bus` of the database `TEMMO_PG_DATABASE` names (default `ai_collab`), on the container and with the variables of the DBOS engine above. Attachment bytes stay in `files/` under the bus data directory (`TEMMO_BUS_DATA`, default `<state dir>/bus`). The store creates the schema on first open. Ids come from a `bigserial`; each publish runs `NOTIFY bus_events`, and every open stream reads when that notification arrives, so no stream polls. Retention is 7 days (`TEMMO_BUS_RETENTION_HOURS`).

Run `temmo postgres up` before the bus starts. Without Postgres the bus exits with a message naming that command: the password file is missing, nothing listens on `TEMMO_PG_HOST:TEMMO_PG_PORT`, or the server refuses the store.

| Variable | Default | Meaning |
|---|---|---|
| `TEMMO_BUS_STORE` | `defaults.json` `busStore`, else `postgres` | Only `postgres`. `sqlite` stops the bus: that store is retired. |

## Topics

Topics are project-scoped, DNS-friendly, and at most 64 characters:

- status: `temmo-<project>--status`
- direct inbox: `temmo-<project>--to--<peer>`
- broadcast: `temmo-<project>--to--all`
- activity: `temmo-<project>--activity` (written by hooks, read only by the UI; inbox claims never read it)
- receipts: `temmo-<project>--receipts` (read receipts written by hooks, MCP tools, and the CLI; read only by the UI; see [Receipts](messaging.md#receipts))

Each topic was named `ai-collab-<project>--…` before the rename. The bus stores new posts under the `temmo-` name and serves both names from one stream, so a reader of either name sees every post ([Rename](rename.md#bus-topics-event-names-and-sandboxes)).

Names never contain `--`, so no project/peer pair can collide with another.
