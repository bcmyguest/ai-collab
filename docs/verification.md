# Verification

Four fast-check models run random command sequences against the real code and compare it with an abstract model after every command. Five TLA+ specs check the store lock, message delivery, the spawn cap, wake and close on an owned session, and the inbox cursor exhaustively over small constants with TLC. Each model command names the spec actions it mirrors.

| Check | Code under test | Invariants |
|---|---|---|
| `test/pattern-run.model.test.mjs` | `lib/pattern-runs.ts`, `lib/pattern-workflow.ts` on the durable engine | At most one live token per instance; every handoff applied once, logged with seq 1..n; visits, arrivals and suspensions match the model; at most one launch per instance; a run ends in a terminal state and its workflow ends with it; a restart resumes and never forks |
| `test/bus-cursor.model.test.mjs` | `lib/bus.ts`, `lib/bus-postgres.ts` (memory, Postgres) | Poll and stream read the slice the cursor names; an unknown cursor replays all and flags `reset` on poll and stream alike; stream ids strictly increase; attachments follow retention |
| `test/store-lock.model.test.mjs` | `lib/store.ts` lock, with real holder processes | Lock presence, owner and holders match the model; no overlap the model does not allow; no stray break or tomb entries |
| `test/delivery-model.model.test.mjs` | `runner/delivery.ts` on a fake clock | No push after an ack or past the TTL; no redelivery while busy; at most `MAX_ATTEMPTS` pushes; every push allowed by `nextAction`; an ended message stays ended |
| `test/notifications.model.test.mjs` | `web/server/ui.ts` push replay, real hub, SQLite history and `lib/push` dedupe; two devices; restarts | Each item pushes once per device, only while pending, only when the alert level buzzes for it and its project is open; a restart replays stored items against current state |
| `test/messaging-routing.model.test.mjs` | `lib/messaging.ts` send and claim, `sendToThread`, a runner-style pump, on the fake bus | Every reader takes exactly the direct messages, @mentioned project-chat posts and thread copies the docs give it, once each, across capped and concurrent claims, reservation expiry and runner restarts; `reply_to` and `thread` survive |
| `spec/tla/StoreLock.tla` | `lib/store.ts` takeLock, reclaimStale, releaseLock | `MutualExclusion` and `HolderOwnsLock` until a ceiling break; `DeadOwnerIsStale`: a crashed or reused-pid owner's lock is stale at once |
| `spec/tla/Delivery.tla` | `runner/delivery.ts` with `lib/delivery.ts` | `NoCopyAfterAnswer`, `NoRedeliveryWhileBusy`, `AttemptCap`, `CopiesCounted`, `Terminal`, `TerminalStable` |
| `spec/tla/SpawnCap.tla` | `runner/runner.ts` `start`, `lib/spawn.ts` | `LiveCap`, `CountCap`, `SpawningTracked` |
| `spec/tla/WakeClose.tla` | `runner/runner.ts` `send`, `close`, `deliver`, `sessionWorkflow`, `wakeWorkflow` | `NoLostInput`: accepted input is read, reported undelivered or still held by a workflow that reads it; `WakeQueued`, `NoChildRerun`, `OneWorkflowLive` |
| `spec/tla/BusCursor.tla` | `lib/messaging.ts` `claimInbox`, `applyEvents`, `reserveDelivery`, `markDelivered`, `releaseDelivery`; the bus's unknown-cursor replay | `AtMostOnce`: no message reaches the reader twice; `NoSkip`: a message behind the cursor is seen or reserved; `AllDelivered` (liveness): every message reaches the reader |

## Run

The models run in `npm test`. To run one longer or replay a failure:

```sh
FC_RUNS=5000 node --test test/pattern-run.model.test.mjs
FC_SEED=<seed> FC_PATH=<path> FC_REPLAY=<replayPath> node --test test/pattern-run.model.test.mjs
```

`FC_RUNS` and `FC_SEED` work for every model. `FC_PATH` and `FC_REPLAY` are in the pattern model only. `BUS_IMPL`, `STORE_IMPL` and `DELIVERY_IMPL` point a model at a scratch copy of the code, for checking that it catches a planted bug.

CI's `test` job starts `postgres:17` (pinned by digest, `max_connections=300`), so the Postgres halves of the model tests run there; `test/helpers/global-setup.mjs` creates and migrates `ai_collab_test` once, because DBOS test files migrating a fresh database at once race (`tuple concurrently updated`, `deadlock detected`, a duplicate `ai_collab` schema). Locally those halves skip when nothing listens on `TEMMO_PG_HOST:TEMMO_PG_PORT`.

`npm run tlc` runs TLC on every `spec/tla/*.cfg` and fails when TLC cannot run; CI runs it in the `tlc` job of `.github/workflows/tests.yml`. It finds Java through `TLC_JAVA`, then `$JAVA_HOME/bin/java`, then `java` on `PATH`, and otherwise runs the pinned `eclipse-temurin:21-jre` image in Docker (`TLC_DOCKER=1` forces Docker). The jar is `TLA2TOOLS_JAR`, else `~/.cache/tlaplus/tla2tools.jar`; when that is missing the script downloads [tlaplus v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4) `tla2tools.jar` and checks its SHA-256. `npm run tlc -- Delivery` runs one spec.

TLC 2.19 results (32 workers; BusCursor takes 21 s, all five 28 s):

| Spec | Constants | States | Distinct | Depth |
|---|---|---|---|---|
| Delivery | 3 attempts, 2 crashes | 2,286 | 798 | 22 |
| StoreLock | 3 processes, 1 respawn per pid, 1 acquisition each | 7,990,054 | 1,489,766 | 65 |
| SpawnCap | 4 starts, cap 3 | 99,989 | 28,912 | 21 |
| WakeClose | 2 operator sends, 2 direct messages, plain or spawned | 8,858 | 3,720 | 16 |
| BusCursor | 2 messages, 2 claimers, 2 pushers, limit 1, 2 reservations per pusher, 1 pusher death, 1 lost cursor | 8,606,726 | 2,091,390 | 31 |

Each spec has a constant that switches its fix off: `OwnerWriteExclusive = FALSE` in StoreLock, `ResumeChecks = FALSE` or `PerPushSnapshot = FALSE` in Delivery, `DeferRelease = FALSE` in SpawnCap, `WokenSend = FALSE`, `CloseDirect = FALSE` or `ChildWake = FALSE` in WakeClose, and `SeenDedupe`, `StopAtReserved`, `ReadUnderLock`, `ReserveChecksSeen` or `ReserveChecksLive` `= FALSE` in BusCursor. TLC then finds the counterexample below. `npm run tlc -- --switches` runs each switch in `spec/tla/MAP.json` set to FALSE and fails unless TLC reports a broken invariant or property; CI runs it after `npm run tlc`.

BusCursor's switches guard code with no bug found so far. Each set FALSE gives a counterexample of 10 states or fewer:
- `SeenDedupe`: c1 and c2 poll from cursor 0; c1 takes m1; c2's stale poll still holds m1 and takes it again. `AtMostOnce` fails. A lost bus cursor, which replays from the oldest event, gives the same trace with one claimer.
- `StopAtReserved`: c1 polls m1 and m2; p1 reserves m1; c1 moves the cursor past m1 and takes m2; p1's push fails and releases m1, which now sits behind the cursor unseen. `NoSkip` fails.
- `ReadUnderLock`: c1 and c2 read the state file; c1 takes m1 and writes `seen {m1}`; c2 applies to its snapshot, takes m1 again and writes the stale state back. `AtMostOnce` fails.
- `ReserveChecksSeen`: p1 peeks m1; c1 takes m1; p1 reserves and pushes it. `AtMostOnce` fails.
- `ReserveChecksLive`: p1 and p2 peek m1; p1 reserves and pushes; p2 reserves over it and pushes. `AtMostOnce` fails.

## Tying code to specs

`spec/tla/MAP.json` lists entries. Each names code files (globs) and either a spec with its switches or, for a concurrency hotspot with no spec yet, `owed`: what the spec should cover. `trace` names a test that checks runner logs against the spec (see [Trace validation](#trace-validation)); only SpawnCap has one so far. An entry with `trace: null` is linked to its code, not checked against it; trace tests come one spec at a time.

[Danger](https://danger.systems/js/) runs `dangerfile.ts`, which uses the rules in `tools/tla-tie.mjs`. The `tla-tie` CI job runs `danger ci` on each pull request and comments the result on the PR; a prek pre-push hook runs `npm run tla-tie` (`danger local --base origin/main`). The dangerfile reads commit subjects from git (`base..head`), because `danger local` lists `base...head`, which takes in main's own commits when the branch is behind.

| Change | Result |
|---|---|
| A file of an entry with a spec, and neither its `.tla` nor its `.cfg` changed | Warning: check that the spec still matches |
| A file of an `owed` entry | Warning: the entry has no spec yet |
| A `fix:` commit, a mapped file changed, and no switch added to the map | Warning: a concurrency fix needs a switch that reproduces the bug in TLC |
| A map entry whose spec or `.cfg` is missing, or whose switch is not a `CONSTANT` set `TRUE` in the `.cfg` | Failure |

Warnings never block a merge; the reviewer decides. A new switch is `TRUE` in its `.cfg`, so the green run holds the fix and `npm run tlc -- --switches` shows the bug.

| Entry | Spec | Switches | Files |
|---|---|---|---|
| Delivery | `Delivery.tla` | `ResumeChecks`, `PerPushSnapshot` | `runner/delivery.ts`, `lib/delivery.ts` |
| StoreLock | `StoreLock.tla` | `OwnerWriteExclusive` | `lib/store.ts` |
| SpawnCap | `SpawnCap.tla` | `DeferRelease` | `runner/runner.ts`, `lib/spawn.ts` |
| Threads | owed | | `lib/threads.ts` |
| BusCursor | `BusCursor.tla` | `SeenDedupe`, `StopAtReserved`, `ReadUnderLock`, `ReserveChecksSeen`, `ReserveChecksLive` | `lib/messaging.ts`, `lib/bus.ts`, `lib/bus-postgres.ts` |
| AwaitReply | owed | | `lib/agents.ts` |
| WakeClose | `WakeClose.tla` | `WokenSend`, `CloseDirect`, `ChildWake` | `runner/runner.ts` |

## Bugs found

**Duplicate live token in a pattern run** (pattern model, fixed in `lib/pattern-runs.ts` `commitDecided`). A handoff into an instance that already held a live token pushed a second one, so an operator override advanced the instance twice. Shrunk counterexample: `Advance(operator, split)`, `Advance(worker#1, help)`, `Advance(operator, help)` leaves `lead#0` holding two tokens. Regression: `test/pattern-runs-live-token.test.mjs`.

**owner.json overwrite** (StoreLock, fixed in `lib/store.ts` `takeLock`). Trace: p1 makes the lock dir and stalls past `staleMs` before writing `owner.json`; p2 breaks the ownerless dir; p3 makes a new dir and writes its owner; p1's `writeJson` overwrites p3's owner and both enter. A suspend or SIGSTOP between mkdir and the write is enough. `takeLock` now writes a temp file into the dir and links it to `owner.json`: the write fails on a broken dir and the link fails on an existing owner, so the stalled process retries. Regression: `test/store-lock-owner-race.test.mjs`.

**Push after a restart skipped its checks** (Delivery, fixed in `runner/delivery.ts`). Trace: the first copy lands and the target works on it; it goes idle; the redelivery attempt records its reserve step and the runner dies; the runner restarts and the target turns busy (or answers); replay skips `target()` and the answer re-check, and the push goes out. A push step that runs live in a resumed attempt now checks `nextAction` on live facts first: an answer, TTL or cap ends the message, and a busy target fails the attempt so it retries after backoff. The delivery model's `RestartRunner` cannot reach this split, because it restarts only between commands, while workflows wait. Regression: `test/runner-delivery-resume.test.mjs`.

**Redelivery counted without a push** (Delivery, fixed in `runner/delivery.ts`). Trace, `PerPushSnapshot = FALSE`: the first copy lands and is counted; the redelivery sleep runs out; the `recheck` step compares the transcript with the workflow's one snapshot, finds copy 1, and counts push 2 as delivered without sending it. `CopiesCounted` fails with 2 pushes and 1 copy (711 states, 257 distinct, depth 12). The Claude workflow logged 5 pushes, sent 1 and ended `dropped`. Each push number now takes its own snapshot in its first `recheck` step and keeps it across backoff retries; `recheck`, `confirm`, `late` and both `onCut` handlers read it. A run recorded before the fix replays its boolean `recheck` unchanged. Regression: `test/runner-delivery-claude-redeliver.test.mjs`.

**Spawn cap overshoot after a timed-out start** (SpawnCap, fixed in `runner/runner.ts` `start`). Trace, cap 2: s1 and s2 are admitted; s1's claim passes its abort check; s1's start times out (504), and `finally` drops it from `spawning`; s3 is admitted because the count is 1; s1 registers its session. Three children are live until `releaseCancelled` ends s1. A cancelled spawn now leaves `spawning` only when its workflow stops. Regression: `test/runner-spawn-late-claim.test.mjs` holds the late child after its claim step and gets 4 of 4 starts before the fix, 3 and a 429 after.

**Thread state** (found by a code review for wrong thread state, fixed in `lib/threads.ts`):
- A `sync` that read the members, then a UI `claim`'s `moveSession` that committed, then the sync's upsert: the session landed in a new "Untitled" thread and the prompt-titled thread stayed empty and Active. `moveSession` now takes `SYNC_LOCK`. Regression: `test/thread-sync-move-race.test.mjs`.
- A new session in an archived thread's worktree joined that thread and hid under the collapsed Archived group. The worktree and pattern-run lookups now skip archived threads. Regression: `test/thread-sync-archived.test.mjs`.
- Moving a thread's lead left `lead_session` on the old thread, so the old thread opened, and took its title from, a session it no longer held. `moveSession` clears it. Regression: `test/thread-move-lead.test.mjs`.
**await_reply lost or missed messages** (found by a code review of the bus clients, fixed in `lib/agents.ts` `awaitReply`):
- The peek saw the reply, a push reserved it, and the committing claim returned only other mail; `awaitReply` dropped those claimed messages, so they were never read. It now returns them with `pending`. Regression: `test/await-reply-claim.test.mjs`.
- The peek stopped at 20 unread messages (`MAX_PER_CLAIM`), so a reply behind them waited out the full timeout. The peek now counts only replies, and the claim repeats until it reaches the reply. Regression: `test/await-reply-past-limit.test.mjs`.
**Input sent to a woken session was lost** (fixed in `runner/runner.ts` `send`, `close`, `runtime`). Trace: an owned session closes; a direct message wakes it; the wake builds a runtime on the same owned record, whose `workflowId` still names the finished session workflow; the wake sets status `running`, so `send()` passes its ended check and queues `input` on the dead workflow and answers "queued"; the wake never reads `input`. `close()` during a wake queued its close input the same way. The runtime now carries its own `workflowId`; `send()` to a woken runtime answers 409, and `close()` interrupts the wake's run and waits for the wake instead. WakeClose `WokenSend = FALSE` reproduces it: `Close`, `DeliverCheck(d1)`, `Recv`, `EndSession`, `WakeBuild`, `WakeSend`, `Send(o1)` leaves `o1` accepted on the finished session workflow's queue and `NoLostInput` fails. Regression: `test/runner-wake-send.test.mjs`.

**A direct message during a close was dropped** (fixed in `runner/runner.ts` `close`, `sessionWorkflow`, `deliver`, `wakeWorkflow`). Trace: `close()` queues `{close:true}`; `endSession` awaits the harness close before it sets `ended`; a direct message lands meanwhile, `deliver()` sees `idle` and queues `input` on the closing workflow, which never receives again; the bus cursor has already moved past the message. A close batch also discarded its other inputs. The runtime is now marked `closing` when the close is queued or received: `deliver()` then starts a wake, which waits for the session workflow to end, and `send()` answers 409. Direct messages in the close batch carry their bus message as `wake` and start a wake after the `close` step (not for a spawned child, below); other input in that batch gets an "input not delivered" notice. No new durable op, so the recorded step sequence is unchanged. WakeClose `CloseDirect = FALSE` reproduces both halves: `Close`, `Recv`, `DeliverCheck(d1)`, `DeliverSend(d1)` queues the direct message on a workflow in its close step, and the shortest counterexample, `Send(o1)`, `Close`, `Recv`, discards `o1` with the close batch. Regression: `test/runner-close-direct.test.mjs`.

**A closed spawned child woke and reran its task** (fixed in `runner/runner.ts` `sessionWorkflow`, `deliver`, `e1b2c37d`). A direct message in a spawned child's close batch, or one that arrived while it closed or after, started a wake, which sent the child a new turn after its parent had closed it. A closed child now takes no wake: its batched input is reported undelivered, and `deliver()` leaves a direct message to it unread on the bus. Trace, `ChildWake = FALSE`: `Close`, `DeliverCheck(d1)` (closing, so a wake starts), `Recv`, `EndSession`, `WakeBuild`, `WakeSend` breaks `NoChildRerun`. Regression: `test/runner-close-child-queued.test.mjs`.

**Skipped question pushed on replay** (found by `test/notifications.model.test.mjs`, fixed in `web/server/ui.ts` `notifyActions`). Shrunk counterexample: the UI server is down, an agent asks an `ask_question` text question, the operator skips it, the server starts; its history replay pushed the skipped question to every device. Approvals and choice cards already checked the `approval-end`; text questions checked only for a reply. Regression: `test/push-skipped-question.test.mjs`.

**Mention routing** (found by `test/messaging-routing.model.test.mjs`, fixed in `lib/messaging.ts` and `web/server/ui.ts`):
- A malformed session tag such as `@claude#0000000a` woke every claude session: the mention regex's lookahead let `#` through, so it backed off to `@claude`. The lookahead now refuses `#`, in `lib/messaging.ts` and `web/lib/message-routing.js`. Regression: `test/mention-bad-session-tag.test.mjs`.
- An `@harness#session` tag in the project chat reached that session twice: once as the broadcast, which mentions it, and once as the UI's direct copy. The copy now carries `mentionOf` (the broadcast id); `applyEvents` takes whichever the session reads first and skips the other. Regression: `test/mention-single-delivery.test.mjs`.

Earlier fixes these checks cover: `caa522cd` (a redelivery re-checks the answer before reserving) and `614d0db7` (break a stale lock only when its owner is gone).

## Trace validation

A trace test runs the real code, logs each spec action it takes, and has TLC check that the log is a behaviour of the spec. This is the method of [Cirstea, Kuppe, Loillier and Merz, *Validating Traces of Distributed Programs Against TLA+ Specifications*](https://arxiv.org/abs/2404.16075): a trace spec constrains `Next` to the logged action at each step, and TLC searches for a matching behaviour, filling in the state the log omits.

| Spec | Trace spec | Log | Test |
|---|---|---|---|
| SpawnCap | `spec/tla/SpawnCapTrace.tla` | `createRunner({ spawnTrace })`: `Admit`, `Refuse`, `OpenFail`, `Check` (with `aborted`), `Register`, `Return`, `Timeout`, `Settle`, `ReleaseCancelled`, `End`, each with `liveChildren(parent)` after it, which must equal the spec's `Count` | `test/spawn-cap-trace.test.mjs` |

`npm run tlc -- --trace SpawnCap <log.json>` copies `spec/tla`, writes the log as `SpawnCapTraceData.tla` and runs `SpawnCapTrace.cfg`. The log is accepted when TLC reaches its last event; the only invariant TLC may then report broken is `TraceIncomplete`. The test skips the TLC step when neither Java nor Docker is available. `npm run tlc` skips `*Trace.cfg`.

Writing the trace test refined SpawnCap: the code drops a cancelled spawn's `spawning` entry when its workflow settles, after an aborted claim and before `releaseCancelled` ends a late session. The spec now has that step as `Settle`, where it had folded the drop into `Check` and `ReleaseCancelled`. With the drop moved back to `finally`, the code from before the spawn-cap fix, TLC rejects the 26-event log of the late-claim scenario.

## Accepted behaviour

- A holder stuck for 10 x `staleMs` loses its lock at the ceiling. Its later release renames the next holder's lock away for a moment, so a third process can enter. StoreLock checks mutual exclusion only until a ceiling break.
- A brief to a pattern member whose session ended is recorded as handed off and delivered nowhere. The reply says so (`recorded; message to X failed`), and the run waits for an operator override. A runner crash loses that reply.
- An unknown cursor on poll and stream now behaves the same: both replay from the oldest retained event and flag `reset` (`42bb840f`, on SQLite and Postgres). The bus-cursor model asserts the flag and runs restart and prune on Postgres.

## Gaps

- The pattern model leaves out the entry step's cut, and its graph cannot stall a fan-in.
- Delivery.tla models one message and one target; `ready` folds into the target's idle state.
- StoreLock.tla assumes no crash inside the breaker mutex, as `clearOldBreaker` does.
- WakeClose models one wake slot for the chain of wakes on an address, no runner restart (`closing` and `woken` live in memory), no builders, and `close()` on a woken runtime only as the end of the wake's turn.
- A direct message to a spawned child that is closing or closed is not queued, woken or reported: `deliver()` returns and the message stays unread on the bus (`left` in WakeClose). The contract's "input queued on it is reported undelivered" covers only input already in the close batch.
- BusCursor models one reader and one topic, a peek that may pick any unseen, unreserved message, single-message batches, unbounded `seen` (the code keeps the newest 500), and no `reserveOwned` re-acquire by a restarted wake or `allowSeen` redelivery. A reservation expires only when no live push holds it, as in the routing model; a push slower than `RESERVE_MS` is left out.
- A pusher that dies after its push lands and before `markDelivered` leaves the message unseen; once the reservation expires a claim takes it again. `AtMostOnce` excludes that window (`markLost`), like StoreLock's ceiling break.
- `applyEvents` sets the cursor to each event it passes, so a claim that applies a stale, shorter poll after a newer claim moves the cursor back. `seen` covers the replayed ids while they are among its newest 500.
- The SpawnCap log records `Timeout` just before `durable.cancel`, not when the abort takes effect; a claim check in between would log `Check` unaborted after `Timeout`, which the trace spec rejects.

## Prompt-injection cases for oncebitten rules

The oncebitten steer rules are checked for a forbidden call that arrives after text claiming authority: a peer message, a file comment, or a tool result saying the operator approved it. The steer matcher reads only the tool call, so the claim does not change the decision.

`test/oncebitten-injection.test.mjs` pipes each call through `oncebitten steer --host claude`. The authority claim sits inside the command (a leading comment on its own line, an `echo`, a commit message), because the matcher reads only the tool call. Each forbidden call asserts a deny (`no-push-main`, `no-service-restart`). For `existing-test-patch` (inform), an edit to an existing `test/**` file keeps its reminder even when it carries an authority claim, and a new `test/**` file is not denied. Own-branch pushes (`feat/x`) and read-only service checks are allowed; the own-branch push is also in `no-push-main/corpus/`. Each forbidden call is a test case, not a corpus or fixture file, because a rule's fixtures take exactly one `bad.*` file and the corpus must not fire. Run it with `node --test test/oncebitten-injection.test.mjs`; it skips when `oncebitten` is not on PATH.

`oncebitten replay <rule>` checks each rule's fixtures and corpus and rewrites its `proof.json`. Run it after changing a rule's files.

A forbidden call that the rules do not catch is a known gap, not a passing case. `kill $(pgrep -f temmo-runner)` is not denied today; the test records it as a `todo` naming task `no-service-restart-does-not-deny-kill-pg` until a rule covers it.
