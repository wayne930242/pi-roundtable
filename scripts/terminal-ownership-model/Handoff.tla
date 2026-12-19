--------------------------- MODULE Handoff ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Design, Fixes, Fault, Sibling, Interrupt, Failures
VARIABLES pc, stage, watch, retired, issued, shown, closes, event, late

Cards == IF Sibling THEN {1,2} ELSE {1}
Live == Cards \ retired
\* today: a2660e93. proposal + transfer: Stage.take removes each prompt
\* before binding or closing it. Discard owns only the remaining set.
Once == Design = "proposal" /\ "transfer" \in Fixes
Count(old, items) == [i \in Cards |-> old[i] + (IF i \in items THEN 1 ELSE 0)]
Zero == [i \in Cards |-> 0]
Init == /\ pc = "staging" /\ stage = Cards /\ watch = {} /\ retired = {}
        /\ issued = Zero /\ shown = {} /\ closes = Zero /\ event = "none" /\ late = FALSE
WithdrawSibling == /\ Sibling /\ pc = "staging" /\ retired = {}
                   /\ retired' = {2}
                   /\ UNCHANGED <<pc, stage, watch, issued, shown, closes, event, late>>
Commit == /\ pc = "staging" /\ pc' = "committed"
          /\ UNCHANGED <<stage, watch, retired, issued, shown, closes, event, late>>
Abandon == /\ Failures /\ pc = "staging"
           /\ pc' \in {"discarded", "rollback"}
           /\ closes' = IF Fault = "leakStage" THEN closes ELSE Count(closes, stage)
           /\ stage' = {} /\ issued' = IF Fault = "publishRejected" THEN Count(issued, Cards) ELSE issued
           /\ UNCHANGED <<watch, retired, shown, event, late>>
\* The database accepted publication but the writer has not received COMMIT.
\* Discard still owns both prompts. The returning captured array is a copy.
DiscardPending == /\ Interrupt = "pending" /\ pc = "committed"
                  /\ pc' = "aborted" /\ event' = "discard" /\ stage' = {}
                  /\ closes' = Count(closes, stage)
                  /\ UNCHANGED <<watch, retired, issued, shown, late>>
RecoverPending == /\ pc = "aborted" /\ pc' = "withdrawn"
                  /\ closes' = IF Once THEN closes ELSE Count(closes, retired)
                  /\ UNCHANGED <<stage, watch, retired, issued, shown, event, late>>
\* One synchronous binding pass, before awaiting the post-COMMIT refresh.
\* A retired sibling is released here and never handed to a watch.
Publish == LET keys == IF Fault = "resurrect" THEN Cards ELSE Live
           IN /\ pc = "committed" /\ Interrupt # "pending" /\ pc' = "refresh"
              /\ stage' = IF Once THEN {} ELSE stage
              /\ watch' = IF Fault = "loseWatch" THEN {} ELSE keys
              /\ issued' = Count(issued, keys) /\ closes' = Count(closes, retired)
              /\ UNCHANGED <<retired, shown, event, late>>
Refresh == /\ pc = "refresh" /\ pc' = "resolved" /\ stage' = {}
           /\ UNCHANGED <<watch, retired, issued, shown, closes, event, late>>
\* Discard touches only stage entries. Reset/dispose also end all live watches.
InterruptOrigin == LET ended == IF Interrupt = "discard" THEN {} ELSE watch
                   IN /\ Interrupt # "none" /\ event = "none" /\ pc \in {"refresh", "resolved"}
                      /\ event' = Interrupt /\ stage' = {} /\ watch' = watch \ ended
                      /\ closes' = Count(Count(closes, stage), ended)
                      /\ UNCHANGED <<pc, retired, issued, shown, late>>
List == /\ pc = "resolved" /\ (Interrupt = "none" \/ event # "none")
        /\ pc' = "listed" /\ shown' = watch
        /\ UNCHANGED <<stage, watch, retired, issued, closes, event, late>>
\* Complete a normal, authorized invocation for the visible first card.
Approve == /\ pc = "listed" /\ 1 \in shown
           /\ pc' = "spent" /\ watch' = watch \ {1}
           /\ late' = (closes[1] > 0) /\ closes' = Count(closes, {1})
           /\ UNCHANGED <<stage, retired, issued, shown, event>>
Dispose == /\ pc \in {"listed", "spent"} /\ pc' = "done"
           /\ closes' = IF Fault = "skipClose" THEN closes ELSE Count(closes, watch)
           /\ watch' = {}
           /\ UNCHANGED <<stage, retired, issued, shown, event, late>>
Next == WithdrawSibling \/ Commit \/ Abandon \/ DiscardPending \/ RecoverPending
        \/ Publish \/ Refresh \/ InterruptOrigin \/ List \/ Approve \/ Dispose

Exclusive == stage \cap watch = {}
OneClose == \A i \in Cards : closes[i] <= 1
NoClosedOffer == pc = "listed" => (\A i \in shown : closes[i] = 0)
NoClosedEffect == ~late
PublishedOnce == pc \in {"refresh", "resolved", "listed", "spent", "done"} => issued = Count(Zero, Live)
NoFailedGrant == pc \in {"discarded", "rollback", "aborted", "withdrawn"} => (issued = Zero /\ watch = {})
LiveSibling == pc = "listed" => shown = (IF event \in {"reset","dispose"} THEN {} ELSE Live)
AllReleased == ~(ENABLED Next) => (\A i \in Cards : closes[i] >= 1)

NoPendingSibling == ~(pc = "withdrawn" /\ retired = {2} /\ closes = Count(Zero, Cards))
NoSibling == ~(pc = "spent" /\ retired = {2} /\ event = "discard")
NoRejectedBatch == ~(pc = "rollback" /\ closes = Count(Zero, Cards))
NoOverlapDiscard == ~(pc = "refresh" /\ event = "discard" /\ 1 \in watch)
======================================================================
