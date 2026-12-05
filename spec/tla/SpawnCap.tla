---------------------------- MODULE SpawnCap ----------------------------
(* The per-parent child cap in runner/runner.ts start(): a spawn is admitted when liveChildren(parent) < Cap, and   *)
(* counts in `spawning` until start() returns, then as its live session in `sessions`. The session workflow's claim  *)
(* step checks the abort signal, writes the record, and registers the session (runtime()) after the step's await, so *)
(* Check and Register are two steps. A start that times out (504) cancels the workflow, and its finally drops the    *)
(* pending entry; a claim that already passed its check still registers, and releaseCancelled ends it once the run   *)
(* stops. DeferRelease = TRUE keeps a cancelled spawn in `spawning` until its workflow ends (Settle), the fix this   *)
(* models. SpawnCapTrace.tla checks runner traces against this spec.                                               *)
EXTENDS Naturals, FiniteSets

CONSTANTS Starts, Cap, DeferRelease

VARIABLES phase, waiting, aborted, stopped, spawning

vars == <<phase, waiting, aborted, stopped, spawning>>

(* idle: not started; pending: admitted, opening; checked: claim passed its abort check; live: in `sessions`;   *)
(* ended: session ended or claim failed; refused: over the cap; failed: open failed.                            *)
Phases == {"idle", "pending", "checked", "live", "ended", "refused", "failed"}

TypeOK ==
  /\ phase \in [Starts -> Phases]
  /\ waiting \in [Starts -> BOOLEAN]
  /\ aborted \in [Starts -> BOOLEAN]
  /\ stopped \in [Starts -> BOOLEAN]
  /\ spawning \subseteq Starts

Init ==
  /\ phase = [s \in Starts |-> "idle"]
  /\ waiting = [s \in Starts |-> FALSE]
  /\ aborted = [s \in Starts |-> FALSE]
  /\ stopped = [s \in Starts |-> FALSE]
  /\ spawning = {}

Live == {s \in Starts : phase[s] = "live"}

(* liveChildren(parent): live sessions, plus pending starts whose session has not claimed yet. *)
Count == Cardinality(Live) + Cardinality({s \in spawning : phase[s] # "live"})

Admit(s) ==
  /\ phase[s] = "idle" /\ Count < Cap
  /\ phase' = [phase EXCEPT ![s] = "pending"]
  /\ waiting' = [waiting EXCEPT ![s] = TRUE]
  /\ spawning' = spawning \cup {s}
  /\ UNCHANGED <<aborted, stopped>>

Refuse(s) ==
  /\ phase[s] = "idle" /\ Count >= Cap
  /\ phase' = [phase EXCEPT ![s] = "refused"]
  /\ UNCHANGED <<waiting, aborted, stopped, spawning>>

(* adapter.open throws: the workflow ends and start() answers 502; finally drops the entry. *)
OpenFail(s) ==
  /\ phase[s] = "pending" /\ ~aborted[s]
  /\ phase' = [phase EXCEPT ![s] = "failed"]
  /\ waiting' = [waiting EXCEPT ![s] = FALSE]
  /\ spawning' = spawning \ {s}
  /\ UNCHANGED <<aborted, stopped>>

(* The claim step: wf.signal.throwIfAborted(), then writeOwned; an aborted claim writes the record ended. *)
(* Its entry stays in `spawning` until the workflow stops (Settle).                                    *)
Check(s) ==
  /\ phase[s] = "pending"
  /\ phase' = [phase EXCEPT ![s] = IF aborted[s] THEN "ended" ELSE "checked"]
  /\ UNCHANGED <<waiting, aborted, stopped, spawning>>

(* runtime(): sessions.set, then claims.set resolves the waiting start. *)
Register(s) ==
  /\ phase[s] = "checked"
  /\ phase' = [phase EXCEPT ![s] = "live"]
  /\ UNCHANGED <<waiting, aborted, stopped, spawning>>

(* start() returns the session; finally drops the entry. *)
Return(s) ==
  /\ waiting[s] /\ phase[s] = "live"
  /\ waiting' = [waiting EXCEPT ![s] = FALSE]
  /\ spawning' = spawning \ {s}
  /\ UNCHANGED <<phase, aborted, stopped>>

(* The start timer fires (504): durable.cancel aborts the workflow; finally drops the entry unless DeferRelease. *)
Timeout(s) ==
  /\ waiting[s] /\ phase[s] \in {"pending", "checked"}
  /\ waiting' = [waiting EXCEPT ![s] = FALSE]
  /\ aborted' = [aborted EXCEPT ![s] = TRUE]
  /\ spawning' = IF DeferRelease THEN spawning ELSE spawning \ {s}
  /\ UNCHANGED <<phase, stopped>>

(* The cancelled workflow stops: the deferred finally drops its entry, before releaseCancelled ends a late session. *)
Settle(s) ==
  /\ aborted[s] /\ ~stopped[s] /\ phase[s] \in {"live", "ended"}
  /\ stopped' = [stopped EXCEPT ![s] = TRUE]
  /\ spawning' = spawning \ {s}
  /\ UNCHANGED <<phase, waiting, aborted>>

(* releaseCancelled, after the workflow stopped: endSession marks the late session ended. *)
ReleaseCancelled(s) ==
  /\ stopped[s] /\ phase[s] = "live"
  /\ phase' = [phase EXCEPT ![s] = "ended"]
  /\ UNCHANGED <<waiting, aborted, stopped, spawning>>

(* The child finishes or the parent closes it (close_agent). *)
End(s) ==
  /\ phase[s] = "live" /\ ~aborted[s] /\ ~waiting[s]
  /\ phase' = [phase EXCEPT ![s] = "ended"]
  /\ UNCHANGED <<waiting, aborted, stopped, spawning>>

Next == \E s \in Starts :
  \/ Admit(s) \/ Refuse(s) \/ OpenFail(s) \/ Check(s) \/ Register(s) \/ Return(s) \/ Timeout(s) \/ Settle(s) \/ ReleaseCancelled(s) \/ End(s)

Spec == Init /\ [][Next]_vars

(* What the cap promises: never more than Cap children live, and never more than Cap counted. *)
LiveCap == Cardinality(Live) <= Cap
CountCap == Count <= Cap
(* An entry in `spawning` belongs to a start that is still opening or whose cancelled workflow has not stopped. *)
SpawningTracked == \A s \in spawning : phase[s] \in {"pending", "checked", "live"} \/ (aborted[s] /\ ~stopped[s])
=============================================================================
