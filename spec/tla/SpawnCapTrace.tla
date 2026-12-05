--------------------------- MODULE SpawnCapTrace ---------------------------
(* Trace validation (Cirstea, Kuppe, Loillier, Merz, arXiv 2404.16075): a runner log of SpawnCap actions, from       *)
(* createRunner's spawnTrace, must be a behaviour of SpawnCap. Each event names its action, its start and the        *)
(* runner's liveChildren after it, which must equal Count. SpawnCapTraceData is generated per run (tools/tlc.mjs     *)
(* --trace): Trace, a sequence of events, and TraceCap. TLC accepts the log when it reaches TraceIncomplete's end.   *)
EXTENDS SpawnCap, Sequences, SpawnCapTraceData

VARIABLE l

TraceStarts == {Trace[i].s : i \in DOMAIN Trace}

Ev == Trace[l]

Step(A) == A /\ Count' = Ev.count /\ l' = l + 1

TraceInit == Init /\ l = 1

TraceNext ==
  /\ l <= Len(Trace)
  /\ \/ Ev.action = "Admit" /\ Step(Admit(Ev.s))
     \/ Ev.action = "Queue" /\ Step(Queue(Ev.s))
     \/ Ev.action = "Dequeue" /\ Step(Dequeue(Ev.s))
     \/ Ev.action = "Unqueue" /\ Step(Unqueue(Ev.s))
     \/ Ev.action = "Refuse" /\ Step(Refuse(Ev.s))
     \/ Ev.action = "OpenFail" /\ Step(OpenFail(Ev.s))
     \/ Ev.action = "Check" /\ aborted[Ev.s] = Ev.aborted /\ Step(Check(Ev.s))
     \/ Ev.action = "Register" /\ Step(Register(Ev.s))
     \/ Ev.action = "Return" /\ Step(Return(Ev.s))
     \/ Ev.action = "Timeout" /\ Step(Timeout(Ev.s))
     \/ Ev.action = "Settle" /\ Step(Settle(Ev.s))
     \/ Ev.action = "ReleaseCancelled" /\ Step(ReleaseCancelled(Ev.s))
     \/ Ev.action = "End" /\ Step(End(Ev.s))

TraceSpec == TraceInit /\ [][TraceNext]_<<vars, l>>

(* Violated exactly when every event matched; tools/tlc.mjs --trace reads that violation as acceptance. *)
TraceIncomplete == l <= Len(Trace)
=============================================================================
