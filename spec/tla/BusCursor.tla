---------------------------- MODULE BusCursor ----------------------------
(* One reader's inbox topic in lib/messaging.ts: the committed cursor, the seen ids and the delivery reservations
   in its state file, under concurrent claimers and pushers.
   A claimer (a hook or the waiter, claimInbox with commit) reads a snapshot of the state file, polls the bus from
   its cursor without the lock, then under the inbox lock re-reads the state and runs applyEvents: for each polled
   event it stops at the claim limit, stops before a live reservation, moves the cursor, skips a seen id, and
   otherwise marks it seen and takes it.
   A pusher (web/server/dispatch.ts, or a runner wake) peeks without committing, reserves under the lock
   (reserveDelivery: not seen and not reserved), pushes, then marks the message delivered (markDelivered: seen,
   reservation dropped) or releases it (releaseDelivery).
   A pusher can die; its reservation then expires (RESERVE_MS). A bus restart or prune makes the cursor unknown,
   and the next poll replays from the oldest event (the reset flag in lib/bus.ts and lib/bus-postgres.ts).
   A cursor that is not a bus id (an ntfy-era state file) never reaches the bus: committedId reads it as no cursor,
   and the claimer polls the first-contact window instead. Every cursor here is a bus id.
   Every message is for this reader, so a passed message is either taken or already seen. *)
EXTENDS Naturals

CONSTANTS
  N,                  \* messages published on the topic, ids 1..N in bus order
  Claimers,           \* concurrent claimInbox callers on one state file
  Pushers,            \* concurrent delivery paths that reserve
  Limit,              \* the claim limit (MAX_PER_CLAIM, or a caller's limit)
  MaxTries,           \* reservations per pusher
  MaxCrash,           \* pusher deaths in a behaviour
  MaxReset,           \* bus cursor losses in a behaviour
  SeenDedupe,         \* TRUE: applyEvents skips an id in state.seen
  StopAtReserved,     \* TRUE: applyEvents stops before a reserved id; FALSE: it moves the cursor past it
  ReadUnderLock,      \* TRUE: claimInbox re-reads the state file under the lock; FALSE: it applies to its snapshot
  ReserveChecksSeen,  \* TRUE: reserveDelivery refuses a seen id
  ReserveChecksLive,  \* TRUE: reserveDelivery refuses an id another path holds
  None                \* a model value: no holder

Msgs == 1..N

VARIABLES
  pub,      \* messages published so far: 1..pub
  cursor,   \* the committed cursor, state.topics[inbox].id; 0 before the first claim
  seen,     \* state.seen
  res,      \* state.reserved: the pusher holding each message, or None
  unknown,  \* the bus has lost the cursor: the next poll replays from the oldest event
  cpc,      \* claimer step: idle, read (snapshot taken), polled
  lo,       \* first event each claimer polls
  hi,       \* last event each claimer polled
  snap,     \* the state each claimer read before polling
  ppc,      \* pusher step: idle, peeked, reserved, pushed, down
  pm,       \* the message each pusher works on
  tries,    \* reservations each pusher has taken
  crashes,  \* pusher deaths so far
  resets,   \* bus cursor losses so far
  got,      \* copies of each message the reader received, capped at 2
  markLost  \* history: a pusher died after its push landed and before markDelivered

vars == <<pub, cursor, seen, res, unknown, cpc, lo, hi, snap, ppc, pm, tries, crashes, resets, got, markLost>>

Holder == Pushers \cup {None}
State == [cur: 0..N, seen: SUBSET Msgs, res: [Msgs -> Holder]]

TypeOK ==
  /\ pub \in 0..N
  /\ cursor \in 0..N
  /\ seen \subseteq Msgs
  /\ res \in [Msgs -> Holder]
  /\ unknown \in BOOLEAN
  /\ cpc \in [Claimers -> {"idle", "read", "polled"}]
  /\ lo \in [Claimers -> 1..N+1]
  /\ hi \in [Claimers -> 0..N]
  /\ snap \in [Claimers -> State]
  /\ ppc \in [Pushers -> {"idle", "peeked", "reserved", "pushed", "down"}]
  /\ pm \in [Pushers -> 0..N]
  /\ tries \in [Pushers -> 0..MaxTries]
  /\ crashes \in 0..MaxCrash
  /\ resets \in 0..MaxReset
  /\ got \in [Msgs -> 0..2]
  /\ markLost \in BOOLEAN

Inc(x) == IF x < 2 THEN x + 1 ELSE 2

Free == [m \in Msgs |-> None]
Empty == [cur |-> 0, seen |-> {}, res |-> Free]

Init ==
  /\ pub = 0
  /\ cursor = 0
  /\ seen = {}
  /\ res = Free
  /\ unknown = FALSE
  /\ cpc = [c \in Claimers |-> "idle"]
  /\ lo = [c \in Claimers |-> 1]
  /\ hi = [c \in Claimers |-> 0]
  /\ snap = [c \in Claimers |-> Empty]
  /\ ppc = [p \in Pushers |-> "idle"]
  /\ pm = [p \in Pushers |-> 0]
  /\ tries = [p \in Pushers |-> 0]
  /\ crashes = 0
  /\ resets = 0
  /\ got = [m \in Msgs |-> 0]
  /\ markLost = FALSE

ClaimVars == <<cpc, lo, hi, snap>>
PushVars == <<ppc, pm, tries>>

\* A sender publishes the next message on the topic.
Publish ==
  /\ pub < N
  /\ pub' = pub + 1
  /\ UNCHANGED <<cursor, seen, res, unknown, ClaimVars, PushVars, crashes, resets, got, markLost>>

\* Mirrors bus-cursor model test RestartBus and Prune: the bus forgets the cursor, and a poll from it replays all with reset.
LoseCursor ==
  /\ resets < MaxReset /\ ~unknown
  /\ unknown' = TRUE
  /\ resets' = resets + 1
  /\ UNCHANGED <<pub, cursor, seen, res, ClaimVars, PushVars, crashes, got, markLost>>

\* Mirrors routing model test claim and claim2: claimInbox reads the state file without the lock (snapshot).
Read(c) ==
  /\ cpc[c] = "idle"
  /\ cpc' = [cpc EXCEPT ![c] = "read"]
  /\ lo' = [lo EXCEPT ![c] = IF unknown THEN 1 ELSE cursor + 1]
  /\ snap' = [snap EXCEPT ![c] = IF ReadUnderLock THEN Empty ELSE [cur |-> cursor, seen |-> seen, res |-> res]]
  /\ UNCHANGED <<pub, cursor, seen, res, unknown, hi, PushVars, crashes, resets, got, markLost>>

\* fetchTopics: the poll from the snapshot's cursor returns every event published by now.
Poll(c) ==
  /\ cpc[c] = "read"
  /\ cpc' = [cpc EXCEPT ![c] = "polled"]
  /\ hi' = [hi EXCEPT ![c] = pub]
  /\ UNCHANGED <<pub, cursor, seen, res, unknown, lo, snap, PushVars, crashes, resets, got, markLost>>

(* applyEvents over events i..h. st holds the cursor, seen ids and messages taken (as a set and a count).
   A seen id is skipped without counting; with SeenDedupe = FALSE it is taken again. *)
RECURSIVE Walk(_, _, _, _)
Walk(i, h, r, st) ==
  IF i > h \/ st.n >= Limit THEN st
  ELSE IF r[i] # None
       THEN IF StopAtReserved THEN st ELSE Walk(i + 1, h, r, [st EXCEPT !.cur = i])
  ELSE IF SeenDedupe /\ i \in st.seen
       THEN Walk(i + 1, h, r, [st EXCEPT !.cur = i])
  ELSE Walk(i + 1, h, r, [st EXCEPT !.cur = i, !.seen = @ \cup {i}, !.take = @ \cup {i}, !.n = @ + 1])

\* Under the inbox lock: read the state (or use the snapshot), apply the polled events, write the whole state back.
Apply(c) ==
  /\ cpc[c] = "polled"
  /\ LET base == IF ReadUnderLock THEN [cur |-> cursor, seen |-> seen, res |-> res] ELSE snap[c]
         st == Walk(lo[c], hi[c], base.res, [cur |-> base.cur, seen |-> base.seen, take |-> {}, n |-> 0])
     IN /\ cursor' = st.cur
        /\ seen' = st.seen
        /\ res' = base.res
        /\ got' = [m \in Msgs |-> IF m \in st.take THEN Inc(got[m]) ELSE got[m]]
        \* A written cursor is an id the bus knows again.
        /\ unknown' = (unknown /\ st.cur = base.cur)
  /\ cpc' = [cpc EXCEPT ![c] = "idle"]
  /\ UNCHANGED <<pub, lo, hi, snap, PushVars, crashes, resets, markLost>>

(* Mirrors routing model test pump: a peek with commit false finds a message not seen and not reserved.
   Peek's own walk (cursor, limit, the stop at a reservation) is left out: any such message may be picked. *)
Peek(p) ==
  /\ ppc[p] = "idle" /\ tries[p] < MaxTries
  /\ \E m \in 1..pub :
       /\ m \notin seen /\ res[m] = None
       /\ pm' = [pm EXCEPT ![p] = m]
  /\ ppc' = [ppc EXCEPT ![p] = "peeked"]
  /\ UNCHANGED <<pub, cursor, seen, res, unknown, ClaimVars, tries, crashes, resets, got, markLost>>

\* reserveDelivery under the inbox lock: a seen or held id is refused and the pusher moves on.
Reserve(p) ==
  /\ ppc[p] = "peeked"
  /\ LET m == pm[p]
         ok == (~ReserveChecksSeen \/ m \notin seen) /\ (~ReserveChecksLive \/ res[m] = None)
     IN IF ok
        THEN /\ res' = [res EXCEPT ![m] = p]
             /\ ppc' = [ppc EXCEPT ![p] = "reserved"]
             /\ tries' = [tries EXCEPT ![p] = @ + 1]
        ELSE /\ ppc' = [ppc EXCEPT ![p] = "idle"]
             /\ UNCHANGED <<res, tries>>
  /\ UNCHANGED <<pub, cursor, seen, unknown, ClaimVars, pm, crashes, resets, got, markLost>>

\* The push lands in the session.
Push(p) ==
  /\ ppc[p] = "reserved"
  /\ got' = [got EXCEPT ![pm[p]] = Inc(@)]
  /\ ppc' = [ppc EXCEPT ![p] = "pushed"]
  /\ UNCHANGED <<pub, cursor, seen, res, unknown, ClaimVars, pm, tries, crashes, resets, markLost>>

\* Mirrors routing model test settle fail: releaseDelivery deletes the reservation, whoever holds it.
Fail(p) ==
  /\ ppc[p] = "reserved"
  /\ res' = [res EXCEPT ![pm[p]] = None]
  /\ ppc' = [ppc EXCEPT ![p] = "idle"]
  /\ UNCHANGED <<pub, cursor, seen, unknown, ClaimVars, pm, tries, crashes, resets, got, markLost>>

\* Mirrors routing model test settle ok: markDelivered adds the id to seen and deletes the reservation.
Mark(p) ==
  /\ ppc[p] = "pushed"
  /\ seen' = seen \cup {pm[p]}
  /\ res' = [res EXCEPT ![pm[p]] = None]
  /\ ppc' = [ppc EXCEPT ![p] = "idle"]
  /\ UNCHANGED <<pub, cursor, unknown, ClaimVars, pm, tries, crashes, resets, got, markLost>>

\* Mirrors routing model test settle crash and restartRunner: the pusher dies and its reservation stays.
Crash(p) ==
  /\ ppc[p] \in {"peeked", "reserved", "pushed"} /\ crashes < MaxCrash
  /\ ppc' = [ppc EXCEPT ![p] = "down"]
  /\ crashes' = crashes + 1
  /\ markLost' = (markLost \/ ppc[p] = "pushed")
  /\ UNCHANGED <<pub, cursor, seen, res, unknown, ClaimVars, pm, tries, resets, got>>

Restart(p) ==
  /\ ppc[p] = "down"
  /\ ppc' = [ppc EXCEPT ![p] = "idle"]
  /\ UNCHANGED <<pub, cursor, seen, res, unknown, ClaimVars, pm, tries, crashes, resets, got, markLost>>

Holding(p, m) == p \in Pushers /\ ppc[p] \in {"reserved", "pushed"} /\ pm[p] = m

\* Mirrors routing model test tick: RESERVE_MS passes. A live push settles within it, so only an unheld reservation expires.
Expire(m) ==
  /\ res[m] # None /\ ~Holding(res[m], m)
  /\ res' = [res EXCEPT ![m] = None]
  /\ UNCHANGED <<pub, cursor, seen, unknown, ClaimVars, PushVars, crashes, resets, got, markLost>>

Next ==
  \/ Publish \/ LoseCursor
  \/ \E c \in Claimers : Read(c) \/ Poll(c) \/ Apply(c)
  \/ \E p \in Pushers : Peek(p) \/ Reserve(p) \/ Push(p) \/ Fail(p) \/ Mark(p) \/ Crash(p) \/ Restart(p)
  \/ \E m \in Msgs : Expire(m)

(* Claimers, settling pushes, restarts and expiry keep moving; a pusher may stop peeking, fail or die. *)
Fairness ==
  /\ WF_vars(Publish)
  /\ \A c \in Claimers : WF_vars(Read(c)) /\ WF_vars(Poll(c)) /\ WF_vars(Apply(c))
  /\ \A p \in Pushers : WF_vars(Reserve(p)) /\ WF_vars(Push(p)) /\ WF_vars(Mark(p)) /\ WF_vars(Restart(p))
  /\ \A m \in Msgs : WF_vars(Expire(m))

Spec == Init /\ [][Next]_vars /\ Fairness

(* The reader receives no message twice, unless a pusher died between a landed push and markDelivered:
   that message is neither seen nor held once its reservation expires, so a claim takes it again. *)
AtMostOnce ==
  ~markLost => \A m \in Msgs : got[m] <= 1

(* No message falls behind the cursor unless it is seen or held: a released or expired one is polled again. *)
NoSkip ==
  \A m \in 1..cursor : m \in seen \/ res[m] # None

(* Every published message reaches the reader. *)
AllDelivered ==
  <>(\A m \in Msgs : got[m] >= 1)

=============================================================================
