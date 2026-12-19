--------------------------- MODULE Lifecycle ---------------------------
EXTENDS Naturals
CONSTANTS Design, Fixes, Window, Failures, Restart, Loss, Repeat, Fault
VARIABLES db, job, seen

\* One already published durable operation. Owner and peer share db, not job.
\* "proposal" with both fixes is the implemented design; "today" is bb2d9308.
Fix(name) == Design = "proposal" /\ name \in Fixes
Local == Window = "any"
Active == db.phase \in {"queued", "dispatched", "stopping"}
Stoppable == db.phase \in {"open", "queued", "dispatched"}
Route == db.phase = "open" \/ (Local /\ job.handle)
When == CASE Window = "queued" -> job.pc = "waiting"
          [] Window = "running" -> job.pc = "running"
          [] Window = "fence" -> job.pc = "checked"
          [] OTHER -> TRUE
Allowed == ~Fix("owner") \/ Route

Init == /\ db = [phase |-> "open", choice |-> "none", stop |-> "none", lease |-> FALSE]
        /\ job = [pc |-> "idle", handle |-> FALSE, signal |-> FALSE,
                   ticket |-> FALSE, claim |-> "none", calls |-> 0,
                   result |-> "none", lost |-> FALSE, restarted |-> FALSE]
        /\ seen = [answer |-> "none", winner |-> "none", receipt |-> "none", target |-> "none",
                   ack |-> "none", delivered |-> FALSE, after |-> FALSE,
                   retry |-> FALSE, report |-> "none", refused |-> FALSE,
                   answered |-> FALSE, callsAtCrash |-> 0, final |-> "none"]

\* Accepted decision holds the row through commit. A queued row can become
\* visible before the original caller receives COMMIT and attaches a signal.
Approve == /\ db.phase = "open" /\ job.pc = "idle"
           /\ db' = [db EXCEPT !.phase = "queued", !.choice = "approve", !.lease = TRUE]
           /\ job' = [job EXCEPT !.pc = "committed", !.handle = Fix("bind")]
           /\ seen' = [seen EXCEPT !.winner = "approve"]
Decline == /\ db.phase = "open" /\ job.pc = "idle"
           /\ db' = [db EXCEPT !.phase = "declined", !.choice = "decline"]
           /\ seen' = [seen EXCEPT !.winner = "decline", !.answered = TRUE, !.answer = "decline"]
           /\ UNCHANGED job
RejectDecision == /\ Failures /\ db.phase = "open" /\ job.pc = "idle"
                  /\ job' = [job EXCEPT !.pc = "rejected"]
                  /\ seen' = [seen EXCEPT !.answer = "rollback"]
                  /\ UNCHANGED db
LostDecision == /\ Failures /\ job.pc = "committed"
                /\ job' = [job EXCEPT !.pc = "done", !.handle = FALSE]
                /\ db' = [db EXCEPT !.lease = FALSE]
                /\ seen' = [seen EXCEPT !.answer = "lost"]
Attach == /\ job.pc = "committed"
          /\ job' = [job EXCEPT !.pc = "waiting", !.ticket = TRUE, !.handle = TRUE]
          /\ seen' = [seen EXCEPT !.answered = TRUE,
                      !.answer = IF Fault = "omitDecision" THEN "none" ELSE "approve",
                      !.report = IF Fault = "promise" THEN "succeeded" ELSE "queued"]
          /\ UNCHANGED db

\* One optional competitor (same UUID or a late opposite choice) sees the
\* winner, not the ticket. With no lease a locked read must reconcile first.
Orphan == Active /\ ~db.lease
Revive == /\ job.restarted /\ job.calls = 0 /\ db.stop = "none"
          /\ (Fault = "reviveUnknown" /\ db.phase = "unknown") \/ (Fault = "reviveStale" /\ db.phase = "stale")
RepeatPress == /\ Repeat /\ ~seen.retry /\ db.phase # "open" /\ ~Orphan
               /\ seen' = [seen EXCEPT !.retry = TRUE,
                   !.receipt = CASE Fault = "overwrite" -> "decline"
                                 [] Fault = "omit" /\ db.phase = "unknown" -> "none"
                                 [] OTHER -> db.choice,
                   !.report = db.phase]
               /\ job' = CASE Revive -> [job EXCEPT !.ticket = TRUE, !.handle = TRUE, !.pc = "waiting"]
                           [] Fault = "replay" /\ db.phase = "unknown" -> [job EXCEPT !.ticket = TRUE, !.pc = "waiting"]
                           [] OTHER -> job
               /\ db' = IF Revive THEN [db EXCEPT !.phase = "queued", !.lease = TRUE] ELSE db

\* A check from read/control/duplicate decide is an actual output, not just
\* ability to press Stop. All three routes are replayed separately in Bun.
Observe == /\ When /\ Stoppable /\ ~Orphan /\ seen.target = "none"
           /\ seen' = [seen EXCEPT !.target = IF ~Allowed THEN "absent"
                      ELSE IF Local \/ db.phase = "open" THEN "here" ELSE "foreign"]
           /\ UNCHANGED <<db, job>>
Stop == /\ When /\ Stoppable /\ ~Orphan /\ ~seen.refused
        /\ IF Allowed
           THEN /\ db' = [db EXCEPT !.stop = db.phase,
                    !.phase = CASE db.phase = "open" -> "cancelled"
                                [] db.phase = "queued" -> "stopped"
                                [] OTHER -> "stopping"]
                /\ UNCHANGED seen
           ELSE /\ seen' = [seen EXCEPT !.refused = TRUE]
                /\ UNCHANGED db
        /\ UNCHANGED job
\* COMMIT and abort are not atomic. This model has one changing Stop.
\* Concurrent owner retries also signal before replying, tested in Bun.
Notify == /\ db.stop # "none" /\ seen.ack = "none"
          /\ LET sent == Local /\ job.handle /\ Fault # "drop"
             IN /\ seen' = [seen EXCEPT !.delivered = sent,
                    !.ack = IF db.stop = "open" THEN "cancelled"
                            ELSE IF db.stop = "queued" THEN "stopped" ELSE "stopping"]
                /\ job' = [job EXCEPT !.signal = sent]
          /\ UNCHANGED db

\* Run burns the memory-only ticket before waiting on the claim transaction.
Dequeue == /\ job.pc = "waiting" /\ job.ticket
           /\ job' = [job EXCEPT !.ticket = FALSE,
                  !.pc = IF db.phase = "queued" /\ ~job.signal THEN "claiming" ELSE "release"]
           /\ UNCHANGED <<db, seen>>
Claim == /\ job.pc = "claiming" /\ db.phase = "queued"
         /\ db' = [db EXCEPT !.phase = "dispatched"]
         /\ job' = [job EXCEPT !.claim = "confirmed", !.pc = "claimed"]
         /\ UNCHANGED seen
FailClaim == /\ Failures /\ job.pc = "claiming" /\ db.phase = "queued"
             /\ \E wrote \in BOOLEAN :
                /\ db' = IF wrote THEN [db EXCEPT !.phase = "dispatched"] ELSE db
                /\ job' = [job EXCEPT !.claim = IF wrote THEN "uncertain" ELSE "rollback",
                       !.pc = IF Fault = "trust" THEN "checked" ELSE "release"]
             /\ UNCHANGED seen
FencedClaim == /\ job.pc = "claiming" /\ db.phase # "queued"
               /\ job' = [job EXCEPT !.pc = "release"]
               /\ UNCHANGED <<db, seen>>
FinalRead == /\ job.pc = "claimed"
             /\ job' = [job EXCEPT !.pc = IF db.phase = "dispatched" THEN "checked" ELSE "returned",
                    !.result = IF db.phase = "dispatched" THEN "none"
                               ELSE IF job.signal THEN "stopped" ELSE "failed"]
             /\ UNCHANGED <<db, seen>>
\* exact-held checks policy again after the last transaction. It sees a
\* local abort but does not reread another host's newly written stopping row.
Invoke == /\ job.pc = "checked"
          /\ LET run == ~job.signal \/ Fault = "ignore"
             IN /\ job' = [job EXCEPT !.pc = IF run THEN "running" ELSE "returned",
                   !.calls = IF run THEN @ + 1 ELSE @, !.result = IF run THEN "none" ELSE "stopped"]
                /\ seen' = [seen EXCEPT !.after = run /\ seen.ack # "none"]
          /\ UNCHANGED db
Return == /\ job.pc = "running"
          /\ \E result \in (IF Failures THEN {"succeeded", "failed"} ELSE {"succeeded"}) :
              job' = [job EXCEPT !.pc = "returned", !.result = IF job.signal THEN "stopped" ELSE result]
          /\ UNCHANGED <<db, seen>>
Finish == /\ job.pc = "returned"
          /\ db' = IF db.phase \in {"dispatched", "stopping"} THEN [db EXCEPT !.phase = job.result] ELSE db
          /\ job' = [job EXCEPT !.pc = "release"]
          /\ seen' = IF seen.final = "none" /\ db.phase \in {"dispatched", "stopping"}
                     THEN [seen EXCEPT !.final = job.result] ELSE seen
LoseFinish == /\ Failures /\ job.pc = "returned"
              /\ job' = [job EXCEPT !.pc = "release"]
              /\ UNCHANGED <<db, seen>>
Release == /\ job.pc = "release"
           /\ db' = [db EXCEPT !.lease = FALSE,
                  !.phase = IF db.phase = "queued" THEN "stale" ELSE db.phase]
           /\ job' = [job EXCEPT !.pc = "done", !.handle = FALSE]
           /\ seen' = IF seen.final = "none" /\ db.phase = "queued"
                      THEN [seen EXCEPT !.final = "stale"] ELSE seen

\* Losing only the lease need not kill the executor. Losing the process
\* destroys the ticket, not the DB receipt or an effect already started.
Disconnect == /\ Loss /\ db.lease /\ ~job.lost
              /\ job' = [job EXCEPT !.lost = TRUE]
              /\ db' = [db EXCEPT !.lease = FALSE]
              /\ UNCHANGED seen
Crash == /\ Restart /\ ~job.restarted /\ db.phase # "open"
         /\ job' = [job EXCEPT !.pc = "done", !.handle = FALSE, !.ticket = FALSE, !.restarted = TRUE]
         /\ db' = [db EXCEPT !.lease = FALSE,
                   !.phase = IF Fault = "clobber" /\ db.phase = "succeeded" THEN "failed" ELSE @]
         /\ seen' = [seen EXCEPT !.callsAtCrash = job.calls,
                   !.final = IF ~Active /\ @ = "none" THEN db.phase ELSE @,
                   !.ack = IF db.stop # "none" /\ seen.ack = "none" THEN "lost" ELSE @]
Recover == /\ Orphan /\ Fault # "strand"
           /\ db' = [db EXCEPT !.phase = CASE db.phase = "queued" \/ Fault = "forgetDispatch" -> "stale"
                         [] Fault = "uncertainFail" /\ job.restarted /\ job.claim = "uncertain" -> "failed"
                         [] OTHER -> "unknown",
                    !.choice = IF Fault = "erase" /\ db.phase = "queued" THEN "none" ELSE @]
           \* Remember the obligation from dispatch history, not the row written above.
           /\ seen' = [seen EXCEPT !.final = IF @ # "none" THEN @ ELSE
                        IF job.claim \in {"confirmed", "uncertain"} THEN "unknown" ELSE "stale"]
           /\ UNCHANGED job
\* Deliberately faulty duplicate dispatch for the one-use control only.
Again == /\ Fault = "twice" /\ seen.retry /\ job.calls = 1
         /\ job' = [job EXCEPT !.calls = 2]
         /\ UNCHANGED <<db, seen>>
Next == \/ Approve \/ Decline \/ RejectDecision \/ LostDecision \/ Attach \/ RepeatPress
        \/ Observe \/ Stop \/ Notify \/ Dequeue \/ Claim \/ FailClaim \/ FencedClaim
        \/ FinalRead \/ Invoke \/ Return \/ Finish \/ LoseFinish \/ Release
        \/ Disconnect \/ Crash \/ Recover \/ Again

NoForeignTarget == seen.target # "foreign"
NoForeignAck == Local \/ seen.ack \notin {"stopped", "stopping"}
OwnerReachable == ~Local \/ ~seen.refused
SignalDelivered == seen.ack # "stopping" \/ ~job.handle \/ seen.delivered
NoStartAfterAck == ~seen.after
OneCall == job.calls <= 1
KnownCommit == job.calls = 0 \/ (db.choice = "approve" /\ job.claim = "confirmed")
\* A restart is irreversible for this occurrence, even if a writer changes
\* the row back to queued. A disconnected live process is not a restart.
NoReconstruction == /\ db.phase # "unknown" \/ ~job.ticket
                    /\ job.restarted => (job.pc = "done" /\ ~job.handle /\ ~job.ticket
                                       /\ ~db.lease /\ job.calls = seen.callsAtCrash)
SameDecision == /\ db.choice = seen.winner
                /\ seen.retry => seen.receipt = seen.winner
                /\ seen.answered => seen.answer = seen.winner
RecoveryResult == /\ db.phase # "unknown" \/ job.claim \in {"confirmed", "uncertain"}
                  /\ db.phase # "stale" \/ job.claim \in {"none", "rollback"}
                  /\ seen.final # "none" => db.phase = seen.final
ReportTruth == seen.report # "succeeded" \/ (job.calls > 0 /\ job.result = "succeeded")
Runnable == ENABLED Next
NoStranded == Runnable \/ ~Active

\* Negated witnesses. These must fail, separately from the safety rules.
NoLateSuccess == ~(seen.ack = "stopping" /\ db.phase = "succeeded" /\ seen.delivered)
NoPersistingEffect == ~(db.phase = "stopped" /\ job.calls = 1 /\ seen.delivered)
NoFencedStop == ~(job.pc = "returned" /\ seen.delivered /\ job.calls = 0 /\ job.result = "stopped")
NoOrphan == ~(job.restarted /\ seen.retry /\ seen.report = "unknown" /\ job.calls = 1)
NoQueueLoss == ~(job.restarted /\ seen.report = "stale" /\ db.choice = "approve")
NoUncertain == ~(job.claim = "uncertain" /\ db.phase = "unknown" /\ job.calls = 0)
NoRollback == ~(job.claim = "rollback" /\ db.phase = "stale" /\ job.calls = 0)
NoLostAnswer == ~(seen.answer = "lost" /\ db.phase = "stale" /\ seen.receipt = "approve")
NoLiveLoss == ~(job.lost /\ db.phase = "unknown" /\ job.pc = "running" /\ ~job.restarted)
NoForeignSuccess == ~(seen.refused /\ db.phase = "succeeded" /\ job.calls = 1)
NoEarlyStop == ~(db.phase = "stopped" /\ seen.ack = "stopped" /\ job.pc = "committed")
============================================================================
