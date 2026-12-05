# Architecture reviews

The blitz sweeper reads this file to decide whether a review is due: one is due when the newest entry is more than 20 merged `feat` commits old, or when the same area failed review twice. The blitz architect adds an entry here for each review. Put the newest entry first.

## 2026-12-05: pattern runs and the runner (blitz run mxaljq5n9154a4)

Baseline: `63e6124b`, 174 feat merges with no review on record.

**Objective.** Keep pattern runs (factory, feature, blitz, release) easy to change while lanes keep adding role-lifecycle behaviour, and avoid paying for two workflow engines.

**Scope.** `lib/pattern-runs.ts`, `lib/pattern-nudge.ts`, `lib/pattern-checks.ts`, `lib/merge-sweep.ts`, `lib/workflows.ts`, `lib/durable.ts`, and the pattern code inside `runner/runner.ts`. The web graph views and the adapters are out of scope.

**Findings.**

- `runner/runner.ts` is 2481 lines, nearly all inside one `createRunner` closure, and changed in 64 commits since 2026-11-01. Each new role-lifecycle feature (failover #abe52721, wedged-role reaper #185, nudge #188, PR-check wake #199) added a pure planner in `lib/` (good) plus its own stateful glue inside the closure, about 160 `pattern` references in all. Changing role supervision now means reading the whole closure, and many `runner-pattern-*` tests drive a whole runner to cover one decision.
- Two workflow engines ship side by side: `sqlite` (`lib/durable.ts`, the default) and `dbos` (`lib/workflows.ts`, opt-in). `lib/workflows.ts` is full of "mirror the sqlite engine" comments, and the planned DBOS start queue (`concurrency-config-in-the-ui-per-harness`, part c) would be the first feature that exists on only one engine. `DBOS_APP_VERSION` stays `ai-collab-1` on purpose (#176) and must keep that value.
- The DOT trace and the runner share `decide` and `commitDecided`, and `test/factory-trace.test.mjs` covers the graphs without harnesses. Keep both.
- Steer-rule coverage: `temmo-dirs-from-config` still has a stale proof, and `no-service-restart` misses `kill $(pgrep -f temmo-runner)` (task `no-service-restart-does-not-deny-kill-pg`, already filed).

**Constraints.** Runner tests wait on the published event, not on idle. Never restart the live services to prove a change: run a second runner from the worktree (docs/CLAUDE.md). Existing tests change only through a patch. The engine choice is the operator's.

**Tradeoffs.** Extracting role supervision costs one refactor PR that conflicts with any in-flight runner work, so it waits for the concurrency task to land. Dropping an engine removes the mirroring cost but takes away either the zero-dependency default (sqlite) or the Postgres-backed queue and recovery (dbos).

**Risks.** A refactor that changes the order of failover, nudge and the reaper inside `run.wait` breaks replay of in-flight runs. Mitigation: no behaviour change, and the existing `runner-pattern-*`, `pattern-recovery-regressions` and `durable-wake-replay` tests pass unchanged.

**Decided tasks.**

| Task | Blocked on | Acceptance |
|---|---|---|
| `extract-pattern-member-from-runner` | `concurrency-config-in-the-ui-per-harness` | Failover, nudge, check-wake and reaper glue for pattern members moves out of `createRunner` into `lib/pattern-member.ts` behind injected seams (start, save, log, now). No behaviour change. Every existing test passes without edits, and new unit tests cover the module without a runner. |
| `adr-one-workflow-engine` | `concurrency-config-in-the-ui-per-harness` | An ADR in `docs/adr/` that keeps one engine, or that names which features may exist on only one and how a test catches drift. The operator decides through an ask on the task. |
| `reprove-temmo-dirs-from-config` | none | Run `oncebitten replay` on a host that has `oncebitten-checker`, and the rule's `proof.json` is fresh. |
