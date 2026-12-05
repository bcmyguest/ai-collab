# temmo agent index

Temmo connects Claude Code, Codex, Cursor, OpenCode 2 and pi sessions to a phone UI over a private, local message bus: agents post progress and questions, you answer, approve permission prompts, start new sessions and see every tool call as it happens. It gives the operator one place to run, watch and steer a team of coding agents from a phone. Nothing leaves the machine except your Tailscale traffic.

Verify: `prek run --all-files` is the closest single local gate; CI (`.github/workflows/tests.yml`) also runs `npm run tlc`, lint, typecheck, the full `npm test` and `npm run build` (see [docs/development.md](docs/development.md)).

Test waits: poll a completion invariant until a deadline instead of a fixed sleep, see [Waiting for async work](docs/development.md#waiting-for-async-work).

This file is a map. Open the page that owns the task:

- Setup and testing: [docs/development.md](docs/development.md); runner tests wait on the published event, not idle: [Runner tests](docs/development.md#runner-tests); code that runs shell commands in the OpenShell sandbox is proven on a real sandbox before merge: [OpenShell sandbox testing](docs/development.md#openshell-sandbox-testing)
- Primitives catalog, read before adding or changing a building block; reuse what exists, read its adrs first: [.harness/primitives.yaml](.harness/primitives.yaml)
- Decisions: [docs/adr/](docs/adr/)
- Commit / push / PR / review: [.harness/stages/](.harness/stages/) (`commit.md`, `push.md`, `pr.md`, `review.md`)
- UI work: the `antislop-ui`, `antislop-layoutmobile`, `antislop-human` and `ui-sdk` skills; for ui-sdk read `node_modules/@ui-sdk/react/docs/llms.txt` first
- Child agents: [docs/threads.md#one-branch-per-thread](docs/threads.md#one-branch-per-thread)
- Specs: [docs/verification.md#tying-code-to-specs](docs/verification.md#tying-code-to-specs)

Hard rules. The oncebitten rules in `.oncebitten/rules/` enforce these for every agent in this repo:

- Never restart, stop or kill `temmo-bus`, `temmo-ui` or `temmo-runner`: it ends every running agent's turn; ask your parent or the operator (`no-service-restart`)
- Never push `main`; push your own branch, rebased onto `origin/main` (`no-push-main`)
- Back up a live config file under `~/.config/temmo/` to `<file>.bak-<unix time>` and report the file, the change and the backup path to your parent and the operator first (`live-config-backup`)
- Add new test files freely; change an existing test or golden only through a patch under `$CLAUDE_JOB_DIR/tmp/` (else `/tmp/dbg/tmp/`) that says why the old assertion is wrong, and report its path (`existing-test-patch`)

Working with the operator:

- Fix small things without asking: review nits and follow-ups, cleanups, docs fixes, and queuing the obvious next piece of work. Report what you did. Everything else goes back to asking: anything costly to reverse, that spends money, destroys data or another agent's work, changes scope, or that you are unsure is small.
- When the operator says to remember a rule or preference, add it to this file in a PR; keep `.temmo/memory/` for project facts.

Native subagents are off in this repo for every harness (checked-in `.claude/settings.json`, `.codex/config.toml`, `opencode.json`); use `spawn_agent`.

Load `antislop` on every session; add `antislop-code` when cleaning comments.

If `AGENTS.local.md` exists at the repo root, read it and follow it. It holds this machine's private notes and is not committed.
