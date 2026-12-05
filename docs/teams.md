# Teams and patterns

A pattern is a graph of roles and handoffs in DOT, stored as `team.dot`. A team is a legacy pattern: one role per member, no handoffs, no runs.

## Model

The shipped template is `lib/team-templates/fix-and-review/team.dot`:

```dot
digraph "fix-and-review" {
  graph [description="Scope, implement, and review one change; the reviewer sends it back up to three times."];
  lead        [agent="cursor:deepseek-v41-flash-1017-high", prompt="Scope the task into one change with acceptance criteria. Hand off to the implementer."];
  implementer [agent="claude:claude-haiku-5-5", prompt="Edit the code and add or run tests. Hand off the diff and test results to the reviewer."];
  reviewer    [agent="cursor:deepseek-v41-flash-1017-high", prompt="Review the diff against the scope. Run node tools/screen-state.mjs --write /tmp/screen-base.json in the base checkout and node tools/screen-state.mjs --against /tmp/screen-base.json in the change. Include which screens changed, and judge whether those screens are the ones the task named. A review without that result is not done. Approve, or request changes with specific points."];
  lead        -> implementer [on="scope", kind="pair", required=false];
  implementer -> reviewer    [on="diff and test results", kind="pair", required=true];
  reviewer    -> implementer [on="changes requested", kind="pair", required=false, cap=3];
  reviewer    -> lead        [on="approved", kind="pair", required=true];
  lead        -> done        [on="finished", kind="pair", required=false];
}
```

Graph attributes:

| Attribute | Values | Default |
|---|---|---|
| `description` | text | none |
| `max_visits` | 1-50 | unlimited |
| `permission` | `auto-afk`, `inherit`, or a Claude permission mode (`default`, `acceptEdits`, `auto`, `bypassPermissions`, `dontAsk`, `plan`) | `auto` for runs |
| `landing` | `pr`, `packet` or `branch`: how a member finishes branch work ([Landing policy](#landing-policy)) | a draft PR when GitHub is reachable, else a review packet |
| `fallbacks` | comma-separated `harness` or `harness:model` list: the chain this team's roles continue on after their own `fallback`, in place of `defaults.json` `fallbacks` ([Enforcement](#enforcement)) | `defaults.json` `fallbacks` |

Node attributes (a node is a role; its name is `[a-z][a-z0-9-]{0,23}`):

| Attribute | Values | Default |
|---|---|---|
| `agent` | `claude`, `codex`, `cursor` or `opencode`, optionally `:model` checked against the model lists | required |
| `count` | whole number 1-8: N instances of the role | 1 |
| `skill` | a skill name, `[a-z0-9][a-z0-9-]{0,63}` | none |
| `prompt` | the role's responsibility, 1-1000 characters | required for a role in a run |
| `fallback` | `harness` or `harness:model`, the first model the role continues on when its session fails, before the graph's `fallbacks` or else `defaults.json` `fallbacks` ([Enforcement](#enforcement)) | none |
| `code_mode` | `on` or `off`: native code mode for this role's session ([Code mode](code-mode.md)) | `defaults.json` `codeMode`, else on |
| `pattern` | a pattern name: makes the node a call node ([Call nodes](#call-nodes)); it then takes no `agent`, `skill`, `fallback` or `code_mode` | none |

Edge attributes (a handoff; `done` is the only node that is not declared):

| Attribute | Values | Default |
|---|---|---|
| `on` | the event name, 1-60 characters | required |
| `kind` | `pair`, `broadcast` or `fan-in` | `pair` |
| `required` | `true` or `false` | `false` |
| `cap` | whole number 1-10, role-to-role handoffs only | none |
| `overflow` | another event from the same role, on an edge with `cap` | none |

Checks: unknown attributes, kinds, harnesses and models, and edges to undeclared nodes fail with the line number. A node with no `prompt` fails with the node's line ("role `<id>` needs a prompt"). A pair edge needs both roles to have the same `count`. The digraph name is the team name and must match its folder. The first node is the entry role; every role must be reachable from it, and at least one edge must reach `done`.

### What loads from wteam files

Loads: `digraph` with `graph [...]`, node and edge statements, `//` and `/* */` comments, node ids of letters, digits, `_` and `-` (quoted when they contain `-`). Attributes as in the tables above.

Warnings, not errors (the parser reports each with its line; the editor lists them above the text, and the file keeps them as written): `shape`, `label`, `handoff_tokens`, `continue`.

Does not load (the file shows `invalid` with the line):
- `count="$pairs"` or any `$variable`; `count` takes a whole number 1-8.
- `node`, `edge` and `subgraph` defaults.
- Gate nodes: a node with no `agent`.
- An unquoted id containing `-` (`quote ids containing -`).
- Role-to-agent mapping. A role's `agent` is written in the file.

## Enforcement

- Team and pattern members start managed: native subagents are off and shell harness starts are refused. This is cooperative, not a security boundary: it keeps agents on `spawn_agent`, but an agent with a shell can still find a way around it. A member hands work on with `spawn_agent` (see [Agents starting agents](messaging.md#agents-starting-agents)).
- `required: true`: the run finishes only after this handoff has fired. `finished` before that is refused and names the missing handoff.
- `required: false` (guidance): the active role may skip it.
- `cap`: a handoff that would exceed `cap` suspends the run and notifies the operator. Each advance that fires the handoff counts once.
- `overflow`: past the cap, the run fires the named event instead of suspending, as if the role had sent it. The target event cannot overflow again.
- `max_visits`: a handoff that would exceed `max_visits` for a role instance suspends the run and notifies the operator. The entry role counts as its first visit.
- `permission`: the permission mode for this team's roles. A run's Claude start takes the value, else `auto`. A runner-owned Codex, OpenCode or Cursor role takes the runner mode the value names (`default` is `supervised`, `acceptEdits` is `accept-edits`, `auto`, `bypassPermissions` is `full-access`) when the harness has it, else `auto` where offered, else `supervised`. A run in OpenShell always runs `full-access`. `bypassPermissions` starts only in OpenShell or with `TEMMO_ALLOW_HOST_AGENT=1`. `/team-permission <team> <mode>` in a session chat asks the operator to Apply or Cancel on a phone card, and rewrites this attribute only on Apply. `temmo team start <team> <member> --permission <mode> "<task>"` sets one launch of a plain (non-`team.dot`) team's member; a `team.dot` team refuses it.
- In a suspended run, the operator can confirm the pending handoff in the run view. The confirmation applies to that handoff only and is recorded with the operator’s login.
- `fallback`: the first `harness:model` the role continues on when its session fails, ahead of the graph's `fallbacks`, else `defaults.json` `fallbacks`. The role does not ask the operator to switch. The runner (`failoverRole` in `lib/pattern-runs.ts`) starts the next model of that chain for the same role instance, with the role's brief, its last handoff note and a takeover line, when the session cannot start, its turn ends in an error or a usage limit, or its session is gone (ended or missing) for `patternOfflineMinutes` (default 10). The run records each move in `failovers` (role, instance, from, to, reason) and closes the replaced session. A model already tried for the instance is skipped.
- `fallbacks` (graph): replaces `defaults.json` `fallbacks` for every role of this team; a role's own model is skipped, so `fallbacks="claude:claude-opus-5-5,claude:claude-haiku-5-5"` moves an Opus role to Haiku and a Haiku role to Opus and never leaves Claude. The factory, feature, blitz and release templates set it. Other teams keep `defaults.json` `fallbacks`.
- A start that fails with `sandbox is not ready` (OpenShell still bringing a sandbox up after a restart) is tried once more on the same model before the chain. The upload itself retries that error for up to 3 minutes first.
- A role whose chain is spent fails the run with every reason and notifies the operator.
- A live role idle with no handoff for `patternIdleHours` (default 6), or gone that long, fails the run ("role pm idle since <date>"). The runner checks once a minute (`reapPatternRuns`), cancels the run's workflow and closes its sessions, so an old run never launches fresh agents.
- A scheduled pattern tick (`runner/pattern-tick.mjs <pattern> "<task>"`) starts a run unless an earlier run of the same pattern and task is unsettled, and then logs which: `skipped: run <id> stuck since <date> (role <role> idle: <session>)` or `skipped: run <id> running since <date>`.
- Only a live instance's session can advance a run. The operator's UI can override and records the operator's login on the handoff.
- A run uses the pattern snapshot taken at start; later edits to the file do not change it.
- Handoff notes reach the next role labeled as untrusted data.
- A finished or failed run sends each role's session a closing message ("Stop work on this run"). The operator gets a project broadcast on failure.
- New DOT runs share the runner’s start rate limit. Roles within a run can start as soon as their handoff is ready. Legacy JSON patterns use the project’s 10-second start gate.

## Landing policy

A member never pushes `main`. When its work is on a branch, it finishes with:

```sh
temmo land finish <branch> --proof <file> [--landing pr|packet|branch] [--task <id>]
```

`--proof` names a file with the commands the member ran and their output. The graph attribute `landing` picks the policy, and a local run's role brief names the matching command (`--landing <policy>` only when the team sets one):

| `landing` | Result |
|---|---|
| unset (also a session without a team) | `pr` when `origin` is a GitHub URL and `gh auth status` passes, else `packet` |
| `pr` | Pushes the branch and opens a draft PR into `main` (or reuses the open one). The body lists the commits and the proof. Refused without GitHub; no fallback. |
| `packet` | Pushes nothing. Puts a review packet ([builder review packet](builders.md#review)) for the branch on the project's task board: on `--task <id>`, else on a new task `Review <branch>: <subject>`. Its check reads `not run by the host` with the start of the proof, so it never counts as green. |
| `branch` | Pushes the branch only. |

```dot
digraph "ship" {
  graph [landing="pr"];
  ...
}
```

The attribute is parsed by `lib/catalog/dot.ts`, carried on the pattern by `withExtras` (`lib/catalog/pattern-model.ts`), and kept in the run snapshot, so a later edit does not change a running team. An unknown value fails with its line.

### Finishing from an OpenShell sandbox

A member in an OpenShell sandbox has no `temmo` CLI, no host git and no network beyond its harness API and the host's bus, so it cannot run `land finish`. Its brief tells it to put this line last in its reply, or just before the `PATTERN_ADVANCE` line:

```text
LAND_FINISH {"proof":"<commands you ran and their output>"}
```

After the turn, inside the session's `run.wait` step so the recorded DBOS op sequence is unchanged, the runner on the host (`lib/land-member.ts`) refuses the request unless:

- the session runs in OpenShell, is a member of a running pattern run, and its owned record's folder is that run's worktree (`.claude/worktrees/team-<run>`);
- the host worktree is on `team/<run>`; `main` and `master` are always refused;
- a proof is given, unless the team's `landing` is `branch`.

The member supplies only the proof. The branch, the worktree and the landing policy come from the runner's records and the run snapshot. The runner then copies the sandbox's commits to the worktree (refused while the sandbox has uncommitted changes) and runs `finishBranch` there with the host's git and `gh`. The result, or the reason for a refusal, appears in the session's timeline. It runs before the reply's handoff, so the next role finds the PR or packet. The sandbox gains no command, network access or credential.

## Runs and kinds

A role with `count` N runs N live instances; each has its own session and its brief says "Instance i of N".

- `pair`: instance i of the source hands to instance i of the target. Both roles need the same count.
- `broadcast`: the handoff activates every instance of the target.
- `fan-in`: the handoff waits until every instance of the source role advances on this event, then activates the target.

`pattern start <name> "<task>"` creates a run with the entry role live and starts its sessions with the task and its allowed events. `pattern advance <run> "<event>" ["note"]` takes the handoff named by the event from the calling live instance. The next role receives a temmo message; a role with no session yet starts one.

DOT patterns start through the local runner. It checkpoints the compiled graph and queues advances in its durable log. A run waiting for an event resumes after a restart. If a restart interrupts a start or handoff, the run fails when repeating the operation could duplicate an agent launch or a message.

Each new DOT run shares one worktree (`.claude/worktrees/team-<run>`, branch `team/<run>`) across all its roles. Every role needs an OpenShell-capable adapter: Cursor roles share the run's team sandbox; Claude roles run in the project box `aic-cl-<project>` and share the clone `/sandbox/work/team-<run>`. A role requests a handoff by ending its reply with `PATTERN_ADVANCE {"event":"<event>","note":"<optional note>"}`. The runner verifies that the session belongs to a live role. Operators can advance or confirm handoffs from the UI.

The runner stores run state in `<stateDir>/runner/pattern-runs/<project>/<run>.json` and still reads earlier project run records. `pattern status <run>` lists the role sessions, notes and handoff log.

### Call nodes

A node with `pattern="<name>"` is a call node. When a handoff enters it, the runner starts `<name>` as a child run, records the call role's address as `run:<child id>`, and writes `parent: {run, role, index}` into the child run. The child's task is the call node's prompt, the parent's task and the note that entered it (labeled untrusted). When the child run ends, the runner advances the call role on `done` or `failed`, with the child's last note or error; a call node leaves only on those two events. If the parent has no handoff for the event, the parent fails. A child run skips the operator's 10-second start gap. Each call instance is its own run, so `count=3` gives three children with three worktrees and branches. Call nodes need the runner; a host run without it refuses them. The reaper reports a child's end within a minute if the runner missed it.

## Factory

`lib/team-templates/factory` is the software factory; `feature`, `blitz` and `release` are its child patterns. [ADR 0003](adr/0003-factory-calls-child-patterns.md) records why.

```mermaid
flowchart LR
  pm -- "backlog ready (broadcast)" --> lane
  lane -- claimed --> feature[["feature x3 (child run)"]]
  feature -- "done / failed" --> lane
  lane -- "round over (fan-in)" --> pm
  pm -- "blitz due" --> blitz[["blitz (child run)"]] -- "done / failed" --> pm
  pm -- "release due" --> release[["release (child run)"]] -- "done / failed" --> pm
  pm -- "direction due" --> ceo -- "course set" --> pm
  pm -- stop --> done
```

| Role | Model | Job |
|---|---|---|
| `head` | Opus | Ranks removal candidates with the search that proves no use: dead code, stale or duplicate rules (oncebitten and prose), unused functionality, redundant tests. Removes one item per branch with its imports, docs and tests that only covered it; runs typecheck, lint, `oncebitten check` and the touched tests. |
| `reviewer` | Opus | Repeats the evidence search, re-runs the tests, declines if anything still uses the item or an assertion weakened. |

Its goal is to remove code. Everything goes straight to PRs except removing user-facing functionality, which waits for the operator's answer on the task board.
