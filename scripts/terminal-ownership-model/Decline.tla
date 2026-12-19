--------------------------- MODULE Decline ---------------------------
EXTENDS Naturals
CONSTANTS Design, Fixes, Fault, SelfAbort, Observer, Failures
VARIABLES row, reply, observed, watch, withdrawn, closes, calls, repeated, receipt

\* A live, eligible writer. No loss of authority or independent withdrawal.
Init == /\ row = "open" /\ reply = "none" /\ observed = "none"
        /\ watch = TRUE /\ withdrawn = FALSE /\ closes = 0 /\ calls = 0
        /\ repeated = FALSE /\ receipt = "none"
Write == /\ reply = "none" /\ row' = "declined" /\ reply' = "pending"
         /\ UNCHANGED <<observed, watch, withdrawn, closes, calls, repeated, receipt>>
Stop == /\ Failures /\ reply = "none" /\ row' = "cancelled" /\ reply' = "pending"
        /\ UNCHANGED <<observed, watch, withdrawn, closes, calls, repeated, receipt>>
Rollback == /\ Failures /\ reply = "none" /\ reply' = "rollback"
            /\ calls' = IF Fault = "rollbackNotify" THEN calls + 1 ELSE calls
            /\ UNCHANGED <<row, observed, watch, withdrawn, closes, repeated, receipt>>
\* The watch is detached before calling close. This signal belongs to the
\* native prompt; it is not a loss of the writer's source or session proof.
Close == /\ closes' = IF watch \/ Fault = "double" THEN closes + 1 ELSE closes
         /\ watch' = FALSE /\ withdrawn' = (withdrawn \/ (watch /\ SelfAbort))
Observe == /\ reply = "pending" /\ observed = "none" /\ Observer # "none"
           /\ observed' = Observer /\ Close
           /\ calls' = IF Fault = "readNotify" THEN calls + 1 ELSE calls
           /\ UNCHANGED <<row, reply, repeated, receipt>>
\* today: a2660e93. proposal + callback: the confirmed writer discounts
\* only the withdrawal that its own native watch caused during close.
Confirm == LET keep == Design = "proposal" /\ "callback" \in Fixes
               notify == IF row = "declined" THEN (~withdrawn \/ keep) ELSE Fault = "stopNotify"
           IN /\ reply = "pending" /\ reply' = "confirmed" /\ Close
              /\ calls' = IF notify THEN calls + 1 ELSE calls
              /\ receipt' = IF Fault = "dropReceipt" THEN "none" ELSE row
              /\ UNCHANGED <<row, observed, repeated>>
Duplicate == /\ reply = "confirmed" /\ ~repeated /\ repeated' = TRUE
             /\ calls' = IF Fault = "repeatNotify" /\ row = "declined" THEN calls + 1 ELSE calls
             /\ receipt' = IF Fault = "replace" THEN "approved" ELSE row
             /\ UNCHANGED <<row, reply, observed, watch, withdrawn, closes>>
Next == Write \/ Stop \/ Rollback \/ Observe \/ Confirm \/ Duplicate

ConfirmedCallback == (reply = "confirmed" /\ row = "declined") => calls >= 1
WriterOnly == calls > 0 => (reply = "confirmed" /\ row = "declined")
AtMostOne == calls <= 1
SingleRelease == closes <= 1 /\ (reply = "confirmed" => closes = 1)
SameReceipt == reply = "confirmed" => receipt = row
NoObserverFirst == ~(observed # "none" /\ reply = "pending" /\ withdrawn /\ row = "declined")
NoConfirmedRepeat == ~(observed # "none" /\ repeated /\ withdrawn /\ calls = 1)
NoSilentStop == ~(row = "cancelled" /\ repeated /\ calls = 0)
NoRollback == ~(reply = "rollback" /\ watch /\ calls = 0)
======================================================================
