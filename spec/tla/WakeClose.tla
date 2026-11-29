---------------------------- MODULE WakeClose ----------------------------
(* One owned session in runner/runner.ts: its session workflow (sessionWorkflow) and its durable input queue, send(),    *)
(* close(), a bus direct message through deliver(), and the wake workflow (wakeWorkflow) that builds a runtime on the  *)
(* same owned record once the session has ended. `rt` is the runtime sessions.get(address) returns: the session        *)
(* workflow's, or the wake's after WakeBuild. `closing` is the session runtime's mark; a wake's runtime never has one. *)
(* Input queued by send() always lands on the session workflow's queue: before the fix send() used record.workflowId, *)
(* which a wake leaves naming the session workflow, and after it a woken runtime refuses input, so the wake's own      *)
(* input queue is never written. The wake reads only its WAKE_TOPIC queue (wakeQ). Wakes of one address run one after  *)
(* another, so one wake slot stands for the chain.                                                                     *)
(*   WokenSend   = TRUE: send() to a woken runtime answers 409 (479bc6cb).                                             *)
(*   CloseDirect = TRUE: close() and the close batch mark the runtime closing; send() answers 409 while it closes;       *)
(*                 deliver() turns a direct message into a wake; the close batch's other input is woken or reported,   *)
(*                 not discarded; a wake started during the close waits for the session workflow to end (479bc6cb).    *)
(*   ChildWake   = TRUE: a closed spawned child is never woken; its queued input is reported undelivered (e1b2c37d).    *)
EXTENDS Naturals, FiniteSets

CONSTANTS Ops, Directs, WokenSend, CloseDirect, ChildWake

VARIABLES sw, status, rt, closing, closeQueued, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun

vars == <<sw, status, rt, closing, closeQueued, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun>>

Msgs == Ops \cup Directs

(* sw: live (the recv:input loop), endSession (took the close batch; awaits the harness close), done.                 *)
(* wk: none (no wake in wakeTail), wait (started; waits for the gate and a closing session), built (runtime() ran),     *)
(* run (a wake turn), between (the turn ended; wake.more decides).                                                    *)
(* dir: bus (not read from the stream), checked (passed deliver's gate, caching attachments), done.                    *)
TypeOK ==
  /\ sw \in {"live", "endSession", "done"}
  /\ status \in {"idle", "running", "ended"}
  /\ rt \in {"session", "wake"}
  /\ closing \in BOOLEAN
  /\ closeQueued \in BOOLEAN
  /\ inputQ \subseteq Msgs
  /\ unread \subseteq Msgs
  /\ wk \in {"none", "wait", "built", "run", "between"}
  /\ wakeQ \subseteq Directs
  /\ spawned \in BOOLEAN
  /\ dir \in [Directs -> {"bus", "checked", "done"}]
  /\ tried \subseteq Ops
  /\ accepted \subseteq Msgs
  /\ read \subseteq Msgs
  /\ reported \subseteq Msgs
  /\ left \subseteq Directs
  /\ rerun \in BOOLEAN

(* The session has claimed its record and run its first prompt; it may be a spawned child (spawn and parent set). *)
Init ==
  /\ sw = "live"
  /\ status = "idle"
  /\ rt = "session"
  /\ closing = FALSE
  /\ closeQueued = FALSE
  /\ inputQ = {}
  /\ unread = {}
  /\ wk = "none"
  /\ wakeQ = {}
  /\ spawned \in BOOLEAN
  /\ dir = [d \in Directs |-> "bus"]
  /\ tried = {}
  /\ accepted = {}
  /\ read = {}
  /\ reported = {}
  /\ left = {}
  /\ rerun = FALSE

Woken == rt = "wake"
(* The closing mark of the runtime send() and deliver() find now. *)
RtClosing == ~Woken /\ closing

(* send()'s refusals: ended, woken (WokenSend), closing (CloseDirect, which is the only writer of closing). *)
Refused == status = "ended" \/ (WokenSend /\ Woken) \/ RtClosing

(* send() answers "queued" or "sent": the input is on the session workflow's queue. *)
Accept(m) ==
  /\ inputQ' = inputQ \cup {m}
  /\ accepted' = accepted \cup {m}

(* wake(): the message joins the wake's WAKE_TOPIC queue, starting a wake when none is in wakeTail. *)
ToWake(ms) ==
  /\ wakeQ' = wakeQ \cup ms
  /\ wk' = IF wk = "none" /\ ms # {} THEN "wait" ELSE wk
  /\ accepted' = accepted \cup ms

(* The operator (or a peer through the runner API) calls send() with a text. *)
Send(o) ==
  /\ o \in Ops \ tried
  /\ tried' = tried \cup {o}
  /\ IF Refused THEN UNCHANGED <<inputQ, accepted>> ELSE Accept(o)
  /\ UNCHANGED <<sw, status, rt, closing, closeQueued, unread, wk, wakeQ, spawned, dir, read, reported, left, rerun>>

(* deliver(), up to the attachment cache: an ended, closing or woken session takes a direct message as a wake; a closing *)
(* spawned child takes none (ChildWake), and the message stays unread on the bus.                                      *)
DeliverCheck(d) ==
  /\ dir[d] = "bus"
  /\ dir' = [dir EXCEPT ![d] = IF status = "ended" \/ RtClosing \/ wk # "none" THEN "done" ELSE "checked"]
  /\ IF status = "ended" \/ RtClosing \/ wk # "none"
     THEN IF ChildWake /\ RtClosing /\ spawned
          THEN left' = left \cup {d} /\ UNCHANGED <<wk, wakeQ, accepted>>
          ELSE ToWake({d}) /\ UNCHANGED left
     ELSE UNCHANGED <<wk, wakeQ, accepted, left>>
  /\ UNCHANGED <<sw, status, rt, closing, closeQueued, inputQ, unread, spawned, tried, read, reported, rerun>>

(* deliver() after the cache: send() with the message as `wake`. A refusal while the captured (session) runtime closes   *)
(* turns into a wake, except for a spawned child under ChildWake; any other refusal is logged and the message stays on  *)
(* the bus. The gate passed only on the session runtime, so `closing` is the captured runtime's mark.                  *)
DeliverSend(d) ==
  /\ dir[d] = "checked"
  /\ dir' = [dir EXCEPT ![d] = "done"]
  /\ IF ~Refused
     THEN Accept(d) /\ UNCHANGED <<wk, wakeQ, left>>
     ELSE IF closing /\ (ChildWake => ~spawned)
          THEN ToWake({d}) /\ UNCHANGED <<inputQ, left>>
          ELSE left' = left \cup {d} /\ UNCHANGED <<inputQ, wk, wakeQ, accepted>>
  /\ UNCHANGED <<sw, status, rt, closing, closeQueued, unread, spawned, tried, read, reported, rerun>>

(* close() on the session runtime: mark closing (CloseDirect), then queue {close:true}. The interrupt of a running turn   *)
(* is TurnEnd. close() on a woken runtime only interrupts the wake's run (the wake closes itself), so it is WakeTurnEnd. *)
Close ==
  /\ ~Woken /\ sw = "live" /\ status # "ended" /\ ~closeQueued
  /\ closing' = (closing \/ CloseDirect)
  /\ closeQueued' = TRUE
  /\ UNCHANGED <<sw, status, rt, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun>>

(* recv:input takes the whole queue as one batch. A batch with the close ends the loop: CloseDirect marks closing and keeps *)
(* the rest as `unread`; without it the rest was discarded.                                                             *)
Recv ==
  /\ sw = "live" /\ status = "idle" /\ (inputQ # {} \/ closeQueued)
  /\ inputQ' = {}
  /\ IF closeQueued
     THEN /\ sw' = "endSession"
          /\ closing' = (closing \/ CloseDirect)
          /\ unread' = IF CloseDirect THEN inputQ ELSE {}
          /\ closeQueued' = FALSE
          /\ UNCHANGED <<status, read>>
     ELSE /\ read' = read \cup inputQ
          /\ status' = "running"
          /\ UNCHANGED <<sw, closing, unread, closeQueued>>
  /\ UNCHANGED <<rt, wk, wakeQ, spawned, dir, tried, accepted, reported, left, rerun>>

TurnEnd ==
  /\ ~Woken /\ status = "running"
  /\ status' = "idle"
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun>>

(* The close step: endSession's harness close returns and the record is ended. Direct messages in the close batch start a *)
(* wake, unless the session is a spawned child (ChildWake); the rest get "input not delivered".                         *)
EndSession ==
  /\ sw = "endSession"
  /\ sw' = "done"
  /\ status' = "ended"
  /\ unread' = {}
  /\ LET woken == IF ChildWake /\ spawned THEN {} ELSE unread \cap Directs
     IN /\ ToWake(woken)
        /\ reported' = reported \cup (unread \ woken)
  /\ UNCHANGED <<rt, closing, closeQueued, inputQ, spawned, dir, tried, read, left, rerun>>

(* The wake passes its gate and, when the runtime it finds is closing, waits for the session workflow's result; then     *)
(* runtime() replaces the session's runtime with one on the same owned record.                                         *)
WakeBuild ==
  /\ wk = "wait"
  /\ RtClosing => sw = "done"
  /\ wk' = "built"
  /\ rt' = "wake"
  /\ UNCHANGED <<sw, status, closing, closeQueued, inputQ, unread, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun>>

(* wake.reserve and wake.send: the batch is read and the record goes running. A spawned child's wake reruns its task.   *)
WakeSend ==
  /\ wk \in {"built", "between"} /\ wakeQ # {}
  /\ read' = read \cup wakeQ
  /\ wakeQ' = {}
  /\ status' = "running"
  /\ wk' = "run"
  /\ rerun' = (rerun \/ spawned)
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, spawned, dir, tried, accepted, reported, left>>

WakeTurnEnd ==
  /\ wk = "run"
  /\ status' = "idle"
  /\ wk' = "between"
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun>>

(* wake.more finds nothing: wake.close ends the record and the wake leaves wakeTail. *)
WakeClose ==
  /\ wk \in {"built", "between"} /\ wakeQ = {}
  /\ status' = "ended"
  /\ wk' = "none"
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun>>

Next ==
  \/ \E d \in Directs : DeliverCheck(d) \/ DeliverSend(d)
  \/ \E o \in Ops : Send(o)
  \/ Close \/ Recv \/ TurnEnd \/ EndSession
  \/ WakeBuild \/ WakeSend \/ WakeTurnEnd \/ WakeClose

Spec == Init /\ [][Next]_vars

(* Input a workflow will still read: the live session's queue, the close batch before the close step, the wake's queue. *)
Held == (IF sw = "live" THEN inputQ ELSE {}) \cup unread \cup wakeQ

(* Every accepted input (send() answered queued or sent, or deliver() handed it to a wake) is read by a live workflow,  *)
(* reported undelivered, or still held for one; none is answered and then dropped.                                      *)
NoLostInput == \A m \in accepted : m \in read \cup reported \cup Held

(* A message on the wake path has a wake to read it. *)
WakeQueued == wakeQ # {} => wk # "none"

(* A closed spawned child never reruns its task. *)
NoChildRerun == spawned => ~rerun

(* A wake builds its runtime only after the session workflow has ended: one live workflow per owned record. *)
OneWorkflowLive == wk \in {"built", "run", "between"} => sw = "done"
=============================================================================
