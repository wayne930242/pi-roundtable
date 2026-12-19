---------------------------- MODULE Capacity ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Shape, Slots, Design, Fixes
VARIABLES pc, gate, job, emitted

\* "proposal" with all three fixes is the implemented design; "today" is bb2d9308.
\* Reserve counts the lane from admission, before the decision pins its session.
\* A = direct approval, first cold reader, or detail of open B while A's
\* invocation is queued. Second reader: sibling detail, or list of the same B.
Direct == Shape = "direct"
Busy == Shape = "sibling"
Count == IF Direct THEN 1 ELSE 2
Clients == 1..Count
Reuse == Design = "proposal" /\ "reuse" \in Fixes
Bound == Design = "proposal" /\ "lane" \in Fixes
SelfCheck == Design = "proposal" /\ "self" \in Fixes
InTx(i) == pc[i] \in {"lock", "inspect", "load", "fetch", "commit"}
Holders == {i \in Clients : InTx(i)}
Active == Cardinality(Holders)
Fetching == Cardinality({i \in Clients : pc[i] = "fetch"})
Pin == (Direct /\ pc[1] \notin {"start", "done"}) \/ (Busy /\ job # "done")
\* A pinned session may serve a transaction, never two concurrently. A
\* callback using the ordinary pool cannot borrow that reserved session.
Used == Active + Fetching + (IF Pin /\ (~Reuse \/ Active = 0) THEN 1 ELSE 0)
Room == Used < Slots
CanBegin == (~Bound \/ Active < Slots - 1) /\ (Room \/ (Reuse /\ Pin /\ Active = 0))

Init == /\ pc = [i \in Clients |-> "start"]
        /\ gate = "cold"
        /\ job = IF Busy THEN "queued" ELSE "done"
        /\ emitted = "none"

Reserve == /\ Direct /\ pc[1] = "start"
           /\ pc' = [pc EXCEPT ![1] = "ready"]
           /\ UNCHANGED <<gate, job, emitted>>
Begin(i) == /\ pc[i] = (IF Direct THEN "ready" ELSE "start") /\ CanBegin
            /\ pc' = [pc EXCEPT ![i] = "lock"]
            /\ UNCHANGED <<gate, job, emitted>>
Row(i) == /\ pc[i] = "lock"
          /\ ~Busy \/ \A j \in Clients \ {i} : pc[j] \notin {"inspect", "load", "fetch", "commit"}
          /\ pc' = [pc EXCEPT ![i] = "inspect"]
          /\ UNCHANGED <<gate, job, emitted>>
\* Busy: each conversationOf needs an independent query. Cold gate: the
\* first reader loads held_actions, all its siblings await that same promise.
Request(i) == /\ pc[i] = "inspect" /\ (Busy \/ gate # "opening")
              /\ pc' = [pc EXCEPT ![i] = IF Busy \/ gate = "cold" THEN "load" ELSE "commit"]
              /\ gate' = IF ~Busy /\ gate = "cold" THEN "opening" ELSE gate
              /\ UNCHANGED <<job, emitted>>
Query(i) == /\ pc[i] = "load" /\ Room
            /\ pc' = [pc EXCEPT ![i] = "fetch"]
            /\ UNCHANGED <<gate, job, emitted>>
Return(i) == /\ pc[i] = "fetch"
             /\ pc' = [pc EXCEPT ![i] = "commit"]
             /\ gate' = IF Busy THEN gate ELSE "warm"
             /\ UNCHANGED <<job, emitted>>
Commit(i) == /\ pc[i] = "commit"
             /\ pc' = [pc EXCEPT ![i] = "done"]
             /\ UNCHANGED <<gate, job, emitted>>
\* Even granting the queued job a turn, it needs a transaction for its
\* dispatch. Collapse its disjoint row checks and successful settlement.
RunJob == /\ job = "queued" /\ CanBegin
          /\ job' = "done"
          /\ UNCHANGED <<pc, gate, emitted>>
\* A separate status read can run on the very backend holding the lock.
\* pg_try_advisory_xact_lock then returns true even for a live job.
Probe == /\ job = "queued" /\ CanBegin /\ emitted = "none"
         /\ emitted' = IF Reuse /\ Active = 0 /\ ~SelfCheck THEN "orphan" ELSE "live"
         /\ UNCHANGED <<pc, gate, job>>
Next == \/ Reserve \/ RunJob \/ Probe
        \/ \E i \in Clients : Begin(i) \/ Row(i) \/ Request(i) \/ Query(i) \/ Return(i) \/ Commit(i)
Runnable == ENABLED Next
Done == job = "done" /\ \A i \in Clients : pc[i] = "done"
NoPoolStall == Done \/ Runnable
LivePin == emitted # "orphan"
\* Negated witnesses, checked only in named reachability configurations.
NoDelayedQuery == ~(Room /\ (\E i \in Clients : pc[i] = "load") /\ Runnable)
NoDrain == ~Done
NoBusyRead == ~(job = "queued" /\ (\A i \in Clients : pc[i] = "done") /\ emitted = "live")
============================================================================
