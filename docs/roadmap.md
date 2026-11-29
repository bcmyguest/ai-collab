# Roadmap

The operator set this order on 2026-11-29. Finish each stage before starting the next.

## 1. Reliability fixes (done)

Found by two Halogen surveys, the PR #29–#32 reviews, and a Halogen child that stalled for nine hours. Halogen children implement them; each fix lands with a test that fails before it.

| # | Change | Where | Status |
|---|---|---|---|
| 1 | Write `deploy-last.json` atomically and treat a corrupt file as missing | `lib/land.ts:272-284` | #35 |
| 2 | Log the first failure of each bus-stream outage | `runner/runner.ts` `watchProject` | #36 |
| 3 | Report registry write failures instead of swallowing them | `lib/sessions/registry.ts`, `runner/runner.ts` | #36 |
| 4 | Fail `askQuestion` when its Stop-hook hold can't be recorded | `lib/questions.ts` | #35 |
| 5 | Name the bad flag on a `deploy` parse error | `lib/land-cli.ts` | #35 |
| 6 | Wait for the second pending-list read in the OpenCode reconnect test | `test/runner-adapter-opencode.test.mjs` | #37 |
| 7 | One bus config and one missing-tool log for all sandboxes | `lib/sandbox-tools.ts`, `lib/builder/policy.ts` | #40 |
| 8 | Widen the durable-sleep restart margin from 60 ms to 800 ms | `test/runner-durable-sleep.test.mjs` | #38 |
| 9 | Turn watchdog: a turn with no activity for 30 minutes is reported to its parent and stops blocking deploys | `runner/runner.ts`, `lib/land.ts` | #41 |
| 10 | End a sandboxed run's whole process tree when the run ends; one child left 20+ idle test processes, the oldest at 8h45m | `runner/adapters/opencode-sandbox.ts` | #42 |

## 2. WakeClose TLA+ spec (done)

`spec/tla/MAP.json` lists WakeClose as owed: wake, send and close on one owned session in `runner/runner.ts`, where two lost-input bugs were found. Model those steps, give each known bug a switch that reproduces it in TLC, and tie the spec in MAP.json ([Tying code to specs](verification.md#tying-code-to-specs)).

Also deferred to this stage: one shared claim and landing module for `runner/adapters/cli-sandbox.ts` and `runner/adapters/opencode-sandbox.ts`, whose copies already differ on builder records.

Done: the spec in #43; the survey in #45 ([Sandbox claim and landing survey](sandbox-landing-survey.md)); `lib/sandbox-claims.ts` in #48. The survey also found Cursor's sync-back running bare `git` (#44).

## 3. Feature work

### Long-session trajectories

Keep long-running and woken sessions on course across compaction, wake and restart. Today a woken session sees only its unread messages (`runner/runner.ts:779-783`), a restarted child gets a fixed "check what you already did" prompt (`runner/runner.ts:99`), and compaction hooks only log activity (`hooks/hooks.json:17,19`).

Sources: smarter-compact's scratchpad, progress note and constraint note (`~/smarter-compact/docs/scratchpad.md`, `docs/configuration.md`), and NVIDIA's "You don't need long context" ([arXiv 2611.05306](https://arxiv.org/abs/2611.05306)). In that paper, the agent writes a six-part recap (objective, facts, changes, verification, dead ends, remaining plan) and restarts with only the task and the recap. Opus 4.5 rose from 70.0 to 74.8 on SWE-bench Verified; open-weight models without compaction training lost, and Qwen 3 Coder Next fell from 53.0 to 3.6 at a 16K budget.

Decisions (operator, 2026-11-29):

| # | Decision |
|---|---|
| 1 | Reimplement in ai-collab; later consider changing smarter-compact so ai-collab can adopt it |
| 2 | All four harnesses, through the runner's wake and restart prompts |
| 3 | Agent and runner both write the pad: the agent writes objective, decisions, dead ends and plan; the runner adds changes and verification from activity rows |
| 4 | Ship without a trial first |
| 5 | Inject the recap at compaction, wake and child restart, and restart with the recap at about 50K tokens: on by default, opt-out per session |
| 6 | One runner-owned pad file per session in the state dir |

Pieces, in order: the pad file and its MCP tool (done); injection at wake, restart and post-compaction start (done); the runner-written changes and verification (done); the constraint line (done); the 50K threshold restart (done); a freshness check of the pad against HEAD and tests on wake (MemTrace, [arXiv 2610.04838](https://arxiv.org/abs/2610.04838)) (done). The pieces listed for this stage are all complete.

Pieces 1 and 2: `lib/pad.ts` keeps one pad file per session under `<state>/<project>/pads/`, written atomically; the `session_pad` MCP tool reads it and writes objective, facts, dead ends and plan (2000 characters each; changes and verification are reserved for the runner); the runner appends the pad to the restart-resume prompt and prepends it to a wake's first turn; the SessionStart hook with source `compact` returns it as context (Claude ignores PostCompact output). Compaction injection covers Claude only; the other harnesses get the pad at wake and restart. `spawn_agent` `pad: false` (or `pad: false` on a runner start) sets the record's `padOff` and disables the tool and every injection.

Piece 3: `lib/pad-activity.ts` derives change lines (edited or written file paths, `git commit` subjects) and verification lines (test, lint and typecheck commands with pass/fail counts or exit code) from the adapters' tool-call events; the runner buffers them per session and `recordRunnerSections` in `lib/pad.ts` writes them into the pad once at each turn end, newest lines surviving the 2000-character cap; a `padOff` record records nothing.

Piece 4: the `constraints` section renders first in the pad and each line carries its source. The runner copies rule-like lines (containing never, always, don't, do not, must not or only, capped at 200 characters) from the start brief into `(brief)` lines and from operator messages into `(operator)` lines; peer messages are never copied. `session_pad` merges the agent's `(agent)` lines beside them, and the 2000-character cap drops the oldest operator lines first and never a `(brief)` line.

Piece 5: when a session's context passes a threshold at a turn end, the runner closes the harness conversation and starts a fresh one on the same record, sending the original task and the pad as the first prompt. The threshold is `AI_COLLAB_PAD_RESTART_TOKENS` (default 50K; 0 turns it off), read through `lib/config.ts`. It fires only at a turn end with no input queued and no approval pending, and at most once per session; if the fresh conversation is still over the threshold after its first turn the runner logs and stops restarting that session. Claude reports usage on its result turn and Codex on `STATE_DELTA` context-threshold events; harnesses that report nothing (OpenCode, Cursor) never restart. `spawn_agent` `padRestart: false` (or `padRestart: false` on a runner start) keeps the pad but skips the restart.

Piece 6: when the runner writes the pad's runner sections it stamps the worktree's `head` and `stampedAt` beside them, and before injecting the pad at wake, restart-resume or threshold restart it compares HEAD; a moved HEAD prepends a Freshness block with the commit count (a stamped commit off the branch reads as a rewrite), up to 10 changed files that also appear in the pad's changes lines, and a rerun note when verification is non-empty (`lib/pad-fresh.ts`). At most three git calls per injection, each under a 30 s timeout; git failure or `padOff` adds nothing, and the `session_pad` tool result is unchanged. The SessionStart compaction hook does not run the check: `scripts/ai-collab-hook.mjs` has no git helper.

Watch: open-weight children (Halogen) may lose accuracy under threshold restarts; if they do, default them to opt-out.

Later: a supervisor loop detector that resets a looping child to a git checkpoint with a short lessons note (TokenEconomizer [arXiv 2610.22732](https://arxiv.org/abs/2610.22732), RIR [arXiv 2609.18304](https://arxiv.org/abs/2609.18304)).
