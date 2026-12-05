# Development

## Tests

```sh
npm ci
H=$(mktemp -d); HOME=$H CODEX_HOME=$H/.codex npm test
npm run build
```

[Verification](verification.md) covers the model-based tests and `npm run tlc`.

### Waiting for async work

- **When** a test or a CI-wait script must wait for background work, **then** replace the fixed sleep with a settle loop that polls a completion invariant (the state the work leaves behind) until a deadline, and fails with the last observed state when the deadline passes, because a fixed sleep races the work under CI and parallel load (the approval-card test's 50 ms wait read its envelope too early until it polled, in f7a0f65d). This applies in tests and in CI-wait scripts alike.

### OpenShell sandbox testing

- **When** a change runs commands inside an OpenShell sandbox (`openshell sandbox exec`, or a staged toolchain's `git` or `node`), **then** run that code against a real OpenShell sandbox before merge, and set `GIT_EXEC_PATH` and `LD_LIBRARY_PATH` in the command, because the fake (`test/helpers/fake-openshell.mjs`) passes without them and the gap shows only on a real sandbox (cursor sessions, last 2026-12-04).

## Publish build

`npm run build:package` (`tools/build-package.mjs`) writes `dist/`, a complete package with the same paths. It copies the `files` entries, then `tsc -p tsconfig.build.json` replaces each `.ts` module's importers with `.js` and emits the `.mjs` code. Node refuses to strip types under `node_modules`, so the published tarball holds no `.ts` file. The release workflow publishes `./dist`, and `npm pack ./dist` builds the same tarball locally.

Tests use an in-process bus (`test/helpers/fake-ntfy.mjs`: the production `lib/bus.ts` server on the memory store, the file keeps its old name) and need no network or API access. The empty `HOME` keeps them away from your agent configs, as CI does.

### UI SDK smoke test

```sh
NEXT_PUBLIC_TEMMO_TEST_BRIDGE=1 TEMMO_NEXT_DIST=.next-demo npm run build
TEMMO_NEXT_DIST=.next-demo node tools/smoke-ui.mjs --ui-sdk
```

The browser runs the SDK's `snapshot()` and `act()` against the outcome form, then submits it to a local fixture. The flag exposes `window.temmoTestBridge` for test builds. For deployment, run `npm run build` with the flag unset.

### Chat browser checks

```sh
npm run build
TEMMO_BROWSER_TEST=1 node --test --test-concurrency=1 test/chat-*-browser.test.mjs
```

The checks use a 390-pixel viewport and the in-process bus fixture. They cover message routing, urgent sends, edits and cancellation in the queue, draft isolation between project and session chats, image uploads and replies, and send confirmation during a slow team start. Set `CHROME_PATH` if Chromium is outside the Playwright cache.

## Owned-session runner

`runner/` holds the `temmo-runner` service: the adapter contract, the claude, codex, cursor, opencode, pi ([pi](pi.md)) and fake adapters, durable workflows through `lib/workflows.ts` (SQLite `runner.db` by default, DBOS on Postgres with `"workflowEngine": "dbos"`), message delivery (`runner/delivery.ts`), schedules and the control socket. Adapters code against [the owned-sessions contract](owned-sessions-contract.md). Run it with `npm run runner`; `deploy/temmo-runner.service` is the user-unit template.

### Runner tests

When a runner test asserts on something published at the end of a session turn (`landTurn`'s notice, a report to the parent): wait for that specific event in `fake.state.publishes`, not for the session to go `idle`. Idle can come back before the turn has started or before its end-of-turn work runs, so the assertion sees nothing: a `landTurn` test found no notice until it waited on the published event.

### Schedules

The runner runs the commands in `~/.config/temmo/schedules.json` on a timer: a JSON array of `{name, everyMinutes, cwd, command, timeoutSec, wakeOnTasks, workspace}`. `wakeOnTasks` names a project: when one of its tasks moves to `done` or `blocked`, the runner starts the schedule at once (checked every 15 s, retried while a tick still runs), so the PM hands off the next task without waiting for the timer. Each tick is a durable workflow whose id starts at most once while `runner.db` is intact; a start after downtime runs only the latest due tick. An invalid entry is reported in `configError` and skipped. Keys, the skip and cut rules, and the control routes are in [Scheduled workflows](owned-sessions-contract.md#scheduled-workflows). `GET /v1/schedules` and `POST /v1/schedules/:name/run` on the control socket show and trigger them.

A tick's command runs in its own transient systemd user scope, the same wrapper a start from the phone uses (`runner/schedules.ts` calls `lib/sessions/scope.ts`), so an agent a tick started survives `systemctl --user restart temmo-runner`. `timeoutSec` is passed to the scope as `RuntimeMaxSec` as well as enforced by the runner, so a command cut off by a restart is still held to its deadline. The runner's timeout and abort still send SIGTERM to the command's process group, which reaches a scoped payload because the scope execs in place. Without systemd, or with `TEMMO_SCOPE=off`, the command is spawned detached exactly as before.

Migrate the feature-request PM tick from the `temmo-pm.timer` systemd user timer. The runner must run first: its unit is a template and not installed.

1. Read the timer and its service without changing them: `systemctl --user cat temmo-pm.timer temmo-pm.service`.
2. Write `~/.config/temmo/schedules.json` with one entry named `pm`. Set `everyMinutes` to the timer's interval, and copy `cwd` and `command` from the service's `WorkingDirectory` and `ExecStart`. Set `timeoutSec` to at least the service's `TimeoutStartSec`.
3. Disable the timer before the schedule runs, so the PM tick does not run twice: `systemctl --user disable --now temmo-pm.timer`.
4. Restart the runner to load the file: `systemctl --user restart temmo-runner.service`.
5. Check the schedule: `curl --unix-socket "$XDG_RUNTIME_DIR/temmo/runner.sock" http://runner/v1/schedules`. `configError` must be empty.
6. Run a tick now: `curl -X POST --unix-socket "$XDG_RUNTIME_DIR/temmo/runner.sock" "http://runner/v1/schedules/pm/run?caller=migration"`. Check that `last.status` is `SUCCESS` and `last.output.ok` is `true`.
7. After a clean tick, remove the timer and service units and run `systemctl --user daemon-reload`.

Rollback: remove the `pm` entry, then re-enable the timer with `systemctl --user enable --now temmo-pm.timer`.

### Starting builders from the PM

Allow the `builder_start` tool on the `temmo` MCP server in the host PM's tool guard. Pass the task ID as `task`, the brief itself as `brief` (up to 4,000 characters), and the calling PM's 16-character lowercase hexadecimal hook label as `session`. Start the brief with a heading or sentence. For Codex, the brief and the appended sandbox notes must fit within 4,000 characters.

```json
{"task":"fix-build","brief":"Fix the failing build and run the test suite.","session":"0123456789abcdef","harness":"codex","model":"gpt-6.2-sol"}
```

To read a brief from a file, use `temmo builder start --task <id> --brief <file>` on the host.

`harness` and `model` use the CLI defaults when omitted. The tool uses the PM's configured project and returns the task, sandbox, worktree, branch, and either the runner session or the systemd unit. It applies the same project pause and sandbox capacity checks as `temmo builder start`. The tool is available through direct host MCP calls. The code-mode allowlists exclude builder launches, and sandboxed builders and scheduled ticks have no direct `builder_start` tool.

### PM and factory operations

`MISSION.md` holds the product vision only. The scheduled PM tick and the [factory](teams.md#factory-config-per-repo) work under these rules; point a PM schedule's prompt in `schedules.json` at this section.

- Run the host gate with the installed Node and npm binaries. The smaller sandbox test suite is insufficient for the host gate.
- oncebitten steer rules in `.oncebitten/rules/` deny or flag these as they run: `main` in a second worktree, hand edits to docs/feature-requests.md, pushing main, service restarts, weakened tests, live config writes without a backup.
- Run `oncebitten check --base main` before marking done; the gate blocks pushes on violations. Rules that name the operator's checkout live in its gitignored `.oncebitten/rules.local/`.
- If the operator's land gate refuses, see [land gate triage](#land-gate-triage). Resolve conflicts in a fresh worktree from origin/main and push the branch, not main.
- A review runs `node tools/screen-state.mjs --write /tmp/screen-base.json` on the base and `--against /tmp/screen-base.json` on the change, and reports which screens changed.
- Run the isolated suite in a subshell `( ... )` so its HOME and harness homes never leak into later commands like builder start.
- Gate merges on isolated HOME: `H=$(mktemp -d); PATH=… HOME=$H TMPDIR=$(mktemp -d -p /dev/shm) npm test`.
- Talk to the operator with send_to_all; never route through the coordinator. A decision about a task goes on the task: `task_update ask` (with options), not ask_question. Each tick, read answered questions in task_list, act on them, then clear_question.
- After every web/UI deploy, run `node deploy/verify-ui.mjs` for the headless smoke and decision inbox check, or use `npm run build -- --deploy-and-verify` to build, restart the UI service, and verify. On failure, revert and redeploy. Builder briefs for web/ changes must say so.
- Isolated suite gate: use mise-installed node/npm binaries (not mise shims) when TMP HOME breaks mise trust.
- Read the builder failure before retrying. Keep a usage-limit verdict and reset time on the existing task. Retry with another operator-approved model or after reset, and continue landing eligible changes.
- Every tick ends with a send_to_all status line: merged, started, running count, and what is waiting on the operator.

## UI capability map

`lib/ui-capabilities.ts` lists each runner capability and every phone control that drives it. A capability is an optional `SessionHandle` method or a `Capabilities` field in `runner/types.d.ts`. `test/ui-capabilities.test.mjs` runs in `npm test`, so CI fails when the UI and the runner disagree. For each adapter in `runner/adapters`, the test opens a handle against the fakes the adapter tests use, then checks:

- **(a)** When the handle has the capability, every mapped control offers it. A slash command must not be `unsupported` in `commandSupport`.
- **(b)** A control that is offered has its capability, or the map names its `fallback`.
- **(c)** For a runner-owned session, each offered control's server action (`ui.handle`) reaches the matching runner client method. For a bus route, only the image hop is checked here; `coveredBy` names the test that covers the others.

The test decides whether a control is offered from the UI code that gates it: `commandSupport`, the snapshot's `modelControl`, `canStop`, `openshellHarnesses`, `RUNNER_PERMISSION_MODES`, and on the UI branch `composerActions` and `cardModes`. It skips a control whose module is not on the branch.

### Add a control or capability

- **New control:** add it under its capability in `UI_CAPABILITIES`. Give its `source`, an `offer` probe and a `route`, the server action and the runner client method it must reach. When a harness without the capability still offers the control correctly, add a `fallback` that says why.
- **New capability:** add an entry named as in `runner/types.d.ts`, with every control that drives it.
- **New adapter:** add a builder to `HANDLES` in the test. The test fails for any `runner/adapters` factory without one.
- **A gap you cannot fix now:** add an `EXPECTED_FAILURES` entry with the check, a reason and a follow-up link. The test fails when that check passes again, so remove the entry with the fix.

The `ui-capability-map` oncebitten rule (steer, inform) reminds an agent of the map when it edits `runner/types.d.ts`, `runner/adapters/**` or `web/server/ui.ts`. oncebitten has only `block` and `steer` modes. A `block` rule would stop the push, and a steer rule cannot read the diff, so this rule fires on every edit to those paths, whether or not the map changes too.

### Known gaps

Each gap is an `EXPECTED_FAILURES` entry.

#### Cursor model switch

The runner-owned Cursor handle has `setModel` (ACP `session/set_config_option`). Nothing reaches it: `SUPPORT.cursor.model` is `unsupported`, `web/server/ui.ts` sets `modelControl` and accepts the `model` action only for Claude, and `runner/runner.ts` `setModel` refuses every other harness.

#### OpenCode /model bypasses the runner

`/model` is offered for OpenCode (`unverified`). `lib/slash.ts` posts it to the OpenCode service directly. The runner-owned handle has no `setModel`, so the runner record keeps the old model.

#### Compact on a runner-owned Cursor session

The session menu shows Compact for every harness. For a runner-owned Cursor session, the runner answers `unsupported`, and `runnerCompact` returns that answer. The UI never falls back to the compaction request that the runner's comment promises.

#### Claude and pi image input

The Claude and pi adapters send `UserInput.images` as image blocks, and their capabilities say `images: true`. `runner/runner.ts` never sets `images`, so an attached image reaches the agent only as a cached file path in the message text.

#### Pi model switch and /permission

The pi handle has `setModel` and `setPermissionMode`. `SUPPORT.pi.model` is `unsupported`, and the header model picker is Claude-only, so nothing reaches `setModel`. `/permission` takes Claude modes only on main; the `/permission` fix on branch `temmo/claude-20261130T040043Z` predates pi.

## Try a branch on the phone UI

`temmo deploy --from <branch|path>` builds a branch or worktree and restarts the services on it; `temmo deploy --main` returns to main. Run `temmo deploy --install-units` once first. Auto deploy holds while a branch is deployed. See [Deploy a branch or worktree](phone-ui.md#deploy-a-branch-or-worktree).

## Session registry

### Session names

The operator UI shows the harness's own name for a session, recorded in the registry (`lib/sessions/registry.ts` `sessionName`):

- Claude Code: hook input `session_title` (SessionStart, UserPromptSubmit; Claude 2.1.330 schema).
- Codex: `thread_name` of the thread's newest line in `$CODEX_HOME/session_index.jsonl`.
- OpenCode: `session_title`, the session title the plugin reads from OpenCode.
- Cursor exposes none; the UI falls back to the folder and the first prompt's words.

A hook inside a subagent carries the parent's session id, so it reports no name. For Claude Code and OpenCode, a machine label (`agent-<hex>`) is dropped.

### Scoped children

Children start in a transient systemd user scope (`lib/sessions/scope.ts`), so a restart of the unit that started them does not kill them. A unit's default `KillMode=control-group` kills every process in its cgroup; a scope is a sibling cgroup, not a child. The scope execs the payload, so the caller keeps stdio, exit code and PID, and `--collect` drops the unit once the payload exits.

A scope is used only where it helps: systemd-run installed, a user manager reachable, and this process started by systemd (a process started by hand leaves nothing to escape). `TEMMO_SCOPE=on` forces it on, `=off` turns it off. Everywhere else, and whenever a live probe of systemd-run fails, callers spawn exactly as before.

## Git hooks

Run `./setup_prek.sh` once. It installs [prek](https://github.com/j178/prek) (through `uv`), runs `npm ci`, and installs two git hooks from `.pre-commit-config.yaml`: whitespace and JSON/YAML checks on `pre-commit`, and [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) on `commit-msg` (`feat:`, `fix:`, `docs:`, `ci:`, `chore:` ...). Run `prek run --all-files` to check the whole repo as CI does.

### Protected main

`./setup_prek.sh` also runs `scripts/install-git-hooks.sh`, which prek cannot do. It copies `scripts/git-hooks/reference-transaction` into the repository's hooks directory (`.git/hooks/`, shared by every worktree) and sets `pull.rebase=false` and `pull.ff=only` in the repository config. The hook aborts any update of `refs/heads/main` whose new commit does not descend from the current one, and any delete of it, so `git update-ref`, `git reset`, `git commit --amend` and a rebase cannot move main backward or drop unpushed commits. Commits on top of main, `git pull --ff-only`, `git pack-refs` and `git gc` still work, and other branches are not checked. Without the pull settings, a global `pull.rebase=true` would turn a plain `git pull` into a rebase that the hook refuses halfway, leaving HEAD detached.

Rerun `scripts/install-git-hooks.sh` after the hook changes.

### Land a branch on main

Landing on `main` and deploying are developer tools for this repository, not `temmo` commands. From your own terminal on the Linux host, in `/home/b/ai-collab` on `main`:

```sh
npm run land -- <branch>
```

`tools/land.mjs` fetches `origin/main`, rebases the local branch onto it in a scratch worktree under `~/.cache/temmo-land/`, and runs the gate there with isolated `HOME`, `CODEX_HOME` and `TMPDIR`: `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`. On green it pushes the rebased commit to `origin/main` with a plain push (a moved `origin/main` rejects it), checks the remote tip with `ls-remote`, removes the worktree, and runs `temmo deploy` in the host checkout, which pulls `--ff-only`, builds and restarts the services (see [Landing from the phone](phone-ui.md#temmo-deploy)). It prints one line, `land: landed <sha> (<branch>) on main` or `land: refused: <reason>`, and leaves the local branch untouched.

The script refuses to run off Linux and inside an agent session (`TEMMO_SESSION` set). Agents finish branch work with `temmo land finish` instead (see [Teams and patterns](teams.md#landing-policy)).

### Land gate triage

- **Branch does not rebase cleanly.** The rebase is aborted and the worktree kept; the script names it. Rebase the branch onto `origin/main` yourself and rerun.
- **A gate step failed.** The refusal names the step and the gate log under `~/.cache/temmo-land/gate-*/`, which keeps stdout and stderr of every step. Nothing was pushed.
- **The gate changed the commit or tracked files.** Fix the step that writes tracked files, then rerun.
- **Push or remote verification failed.** Fetch and inspect `origin/main`. If the rebased commit is already in its history, it landed; otherwise rerun against the new tip.
- **Deploy failed.** `main` was pushed. Read the `temmo deploy` line and rerun `temmo deploy` on the host once fixed.

To land other work by hand, use a worktree:

```sh
git worktree add -b fix/<name> ~/ai-collab/.claude/worktrees/<name> origin/main
git -C ~/ai-collab/.claude/worktrees/<name> push origin HEAD:main
git -C /home/b/ai-collab pull --ff-only
git -C /home/b/ai-collab ls-remote origin refs/heads/main   # confirm the pushed sha
```

## CI

`.github/workflows/tests.yml` runs prek, `npm test` with an empty `HOME`, and `npm run build` on every push and pull request.

`.github/workflows/pages.yml` builds this site from `docs/*.md` with Astro and Starlight in `site/` and deploys it to GitHub Pages on a push to `main` that touches `docs/`, `site/`, or the workflow. Build it locally with Node 24 and pnpm:

```sh
cd site
pnpm install
pnpm test     # sync and link-checker unit tests
pnpm build    # sync docs, check theme contrast, build, check every internal link
```

`pnpm build` fails on a broken relative link in `docs/*.md`, a theme colour pair under WCAG AA contrast, or a broken link or anchor in `dist/`. Add a page by writing `docs/<name>.md` and listing it in `PAGES` in `site/scripts/lib/docs.mjs`.

## Releases

Every push to `main` runs the **Prepare release** workflow (`.github/workflows/prepare-release.yml`) and cuts a release when the commits since the last tag hold a releasable one; a push of only docs, `chore` or the release commit itself skips. Run it by hand on `main` to release now (tick `dry_run` to preview); a manual run with nothing releasable fails. git-cliff (`cliff.toml`) computes the next version from the commits since the last tag: `feat` bumps the minor version, `fix` the patch, and `!` or `BREAKING CHANGE` the minor version below 1.0.0. The workflow writes that version into `package.json`, `package-lock.json`, and the three `*-plugin/plugin.json` manifests, commits `chore(release): vX.Y.Z`, tags it, and dispatches **Release**, which checks the manifests against the tag, re-runs tests and build, publishes a GitHub Release with git-cliff notes, and publishes the package to npm. The npm job uses npm trusted publishing: npm accepts the OIDC token of `release.yml` on `bcmyguest/temmo`, so the repository holds no npm token.

## Re-record the demo

```sh
npm ci
npm run demo                  # next build web, then scripts/demo/record.mjs → docs/demo.{gif,mp4,webm} + demo-poster.png (needs Docker)
```

`scripts/demo/record.mjs` runs the built UI against the in-process bus (`test/helpers/fake-ntfy.mjs`, with a per-run operator token so the approval tap counts as operator-verified) with a throwaway `HOME` and XDG directories and project `calc-demo`, so it touches no real topic, config, task store or session; sessions report the fixed working directory `/work/calc-demo`. Real hook processes (`scripts/temmo-hook.mjs` with fake payloads) and `sendMessage` drive `scripts/demo/scenario.mjs`, one story from the operator's side told through push notifications: chat with two sessions, one session's tool calls, then a push banner for each of an `AskUserQuestion` choice, a permission approval and the "done" reply, each tapped to open the thread where it is answered, allowed or read with its inline screenshot, and the Threads list. Each focal element is scrolled whole into view; one that does not fit is printed as "not whole on screen". CDP `Page.startScreencast` records a 390×844 dark phone viewport at 2×, one PNG per paint with its timestamp. `scripts/demo/encode.mjs` resamples those paints to a steady 30 fps (each output frame holds the latest paint at its time), adds captions and 3× fast-forward (12× for the queued-ping wait), and eases camera marks per output frame with sub-pixel crops; beats show the full screen, with no zoom or highlight. ffmpeg runs from Docker (`jrottenberg/ffmpeg:7.1-ubuntu2404`, or `DEMO_FFMPEG_IMAGE`; never install it on the host) and writes, beside `--out`: `demo.mp4` (H.264, yuv420p, faststart, 30 fps), `demo.webm` (VP9, 30 fps), `demo-poster.png` (the title card), and the README GIF (palettegen `stats_mode=diff`, bayer dither, 20 fps, cut to 18 then 15 fps while it is over 6 MB, and only then shrunk). The docs site home plays the WebM/MP4 in a `<video autoplay muted loop playsinline>` with the poster once all three video files are in `docs/`; the README keeps the GIF, since GitHub READMEs do not play repo-relative video. Both commands print the capture rate (paints per second and the 95th-percentile gap) and each file's size. Beats the UI lacks are skipped and listed. Options: `node scripts/demo/record.mjs --out /tmp/demo.gif --keep` keeps the frames; `node scripts/demo/encode.mjs <frames-dir> out.gif --stills 5,12` re-encodes them and writes `still-<s>-gif.png` and `still-<s>-mp4.png` in the frames directory to compare. Set `DEMO_CHROME` to pick a Chromium binary; by default it uses `~/.cache/ms-playwright/chromium-*`. `test/demo-encode.test.mjs` covers the resampling, the camera ease and the ffmpeg settings without Docker.

Re-record after a UI change that moves a label the scenario selects by (`Send · …`, **Tasks** and **Threads** in the Sections bar, the **Needs your decision** region, **Allow**): the run fails at the first missing element and keeps its frames, so the last frame shows where it stopped. In a git worktree, Turbopack cannot resolve `next` through a symlinked `node_modules`; use a real or hard-linked copy (`cp -al`).
