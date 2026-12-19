--------------------------- MODULE Waiting ---------------------------
EXTENDS Naturals
CONSTANTS Design, Fixes, Fault, Reason, Window, Overlap, Reject
VARIABLES row, job, response, pin, signal, worker, retry, peer, effects

\* One prebound, authorized approval. The blocker does not have to finish.
Init == /\ row = "open" /\ job = "prepared" /\ response = "none"
        /\ pin = TRUE /\ signal = FALSE /\ worker = "blocked" /\ effects = 0
        /\ retry = "none" /\ peer = "none"
\* today: a2660e93. proposal + retire: ManagedControls.observe records
\* termination; the queue's onTerminal handler retires only a waiting job.
Fix(p) == Design = "proposal" /\ p \in Fixes
Approve == /\ job = "prepared" /\ row = "open"
           /\ row' = "queued" /\ job' = "unconfirmed"
           /\ UNCHANGED <<response, pin, signal, worker, retry, peer, effects>>
Rollback == /\ Reject /\ job = "prepared"
            /\ job' = "rejected" /\ pin' = (Fault = "leak")
            /\ UNCHANGED <<row, response, signal, worker, retry, peer, effects>>
Attach == /\ job = "unconfirmed"
          /\ job' = "waiting"
          /\ UNCHANGED <<row, response, pin, signal, worker, retry, peer, effects>>
Start == /\ Window = "running" /\ job = "waiting" /\ row = "queued"
         /\ job' = "running" /\ row' = "dispatched" /\ effects' = 1
         /\ worker' = "started"
         /\ UNCHANGED <<response, pin, signal, retry, peer>>
CanStop == IF Window = "running" THEN job = "running"
           ELSE job = "waiting" \/ (Overlap /\ job = "unconfirmed")
StopWrite == /\ Reason = "stop" /\ CanStop /\ response = "none"
             /\ row' = IF job = "running" THEN "stopping" ELSE "stopped"
             /\ response' = "pending" /\ pin' = (Fault \notin {"early", "unpin"})
             /\ UNCHANGED <<job, signal, worker, retry, peer, effects>>
RejectStop == /\ Reject /\ Reason = "stop" /\ CanStop /\ response = "none"
              /\ response' = "rollback" /\ signal' = (Fault = "speculate")
              /\ UNCHANGED <<row, job, pin, worker, retry, peer, effects>>
\* Withdrawal and the timer signal first. The expiry read persists the deadline.
SourceAbort == /\ Reason \in {"withdraw", "expiry"} /\ job = "waiting" /\ ~signal
               /\ signal' = TRUE
               /\ UNCHANGED <<row, job, response, pin, worker, retry, peer, effects>>
CloseRow == /\ job = "waiting" /\ row = "queued"
            /\ (Reason = "reset" \/ (Reason \in {"withdraw", "expiry"} /\ signal))
            /\ row' = CASE Reason = "reset" -> "stale"
                           [] Reason = "expiry" -> "expired"
                           [] OTHER -> "withdrawn"
            /\ response' = IF Reason = "reset" THEN "pending" ELSE "closed"
            /\ UNCHANGED <<job, pin, signal, worker, retry, peer, effects>>
Deliver == /\ response = "pending"
           /\ signal' = TRUE /\ response' = "delivered"
           /\ UNCHANGED <<row, job, pin, worker, retry, peer, effects>>
Reply == /\ response = "delivered" \/ (Fault = "skip" /\ response = "pending")
         /\ response' = "answered"
         /\ UNCHANGED <<row, job, pin, signal, worker, retry, peer, effects>>
OwnerRetry == /\ Overlap /\ Reason = "stop" /\ retry = "none" /\ response = "pending"
              /\ signal' = TRUE /\ retry' = row
              /\ UNCHANGED <<row, job, pin, response, worker, peer, effects>>
\* A retry samples the exact live pin under lock. Distinguish a retry before
\* notification from a fresh one after all local cleanup steps are exhausted.
Probe == /\ Overlap /\ row = "stopped" /\ peer = "none" /\ ~signal
         /\ peer' = IF pin /\ Fault # "trustRow" THEN "unavailable" ELSE "earlyAck"
         /\ UNCHANGED <<row, job, pin, signal, response, worker, retry, effects>>
Terminal == row \in {"stopped", "stale", "expired", "withdrawn"}
Retire == /\ job = "waiting" /\ signal /\ Terminal
          /\ (Fix("retire") \/ worker = "returned")
          /\ job' = "retired" /\ pin' = FALSE
          /\ UNCHANGED <<row, signal, response, worker, retry, peer, effects>>
LocalStep == ENABLED (Attach \/ Deliver \/ Reply \/ Retire)
Replay == /\ Window = "blocked" /\ Overlap /\ row = "stopped" /\ response = "answered" /\ ~LocalStep
          /\ peer \in {"none", "unavailable"}
          /\ peer' = IF pin \/ Fault = "forget" THEN "missing" ELSE "receipt"
          /\ UNCHANGED <<row, job, pin, signal, response, worker, retry, effects>>
LateRun == /\ worker = "blocked" /\ job \in {"waiting", "retired"}
           /\ signal /\ Terminal
           /\ worker' = IF job = "retired" /\ peer = "receipt" THEN "afterRetry" ELSE "returned"
           /\ effects' = IF Fault = "revive" THEN 1 ELSE 0
           /\ UNCHANGED <<row, job, pin, signal, response, retry, peer>>
Settle == /\ job = "running" /\ response \in {"answered", "rollback"}
          /\ job' = "settled" /\ worker' = "returned"
          /\ row' = IF signal THEN "stopped" ELSE "succeeded"
          /\ UNCHANGED <<pin, signal, response, retry, peer, effects>>
Unlock == /\ job = "settled" /\ pin
          /\ pin' = FALSE
          /\ UNCHANGED <<row, job, signal, response, worker, retry, peer, effects>>
Next == Approve \/ Rollback \/ Attach \/ Start \/ StopWrite \/ RejectStop
        \/ SourceAbort \/ CloseRow \/ Deliver \/ Reply \/ OwnerRetry \/ Probe
        \/ Retire \/ Replay \/ LateRun \/ Settle \/ Unlock

Independent == (Terminal /\ signal /\ job \in {"unconfirmed", "waiting", "retired"}
                /\ ~LocalStep) => ~pin
SignalFirst == (response = "answered" \/ retry # "none") => signal
PinUntilAbort == (row = "stopped" /\ ~signal) => pin
NoEarlyReceipt == peer # "earlyAck"
TerminalReceipt == peer # "missing"
NoLateEffect == Window # "running" => effects = 0
KeepRunning == job = "running" => pin
NoRejectedPin == job = "rejected" => ~pin
NoSpeculation == response = "rollback" => ~signal

NoOverlap == ~(job = "waiting" /\ peer = "unavailable" /\ retry = "stopped" /\ response = "pending")
NoEarlyStop == ~(job = "unconfirmed" /\ response = "answered")
NoLateCallback == worker # "afterRetry"
NoSettlement == ~(job = "settled" /\ signal /\ ~pin /\ effects = 1)
NoRejectedStop == ~(job = "settled" /\ row = "succeeded" /\ response = "rollback")
======================================================================
