--------------------------- MODULE Identity ---------------------------
EXTENDS Naturals
CONSTANTS Fault
VARIABLES card, pending, output

\* The two copies of an input use distinct references, generations, controls,
\* decision UUIDs and invocation IDs. Numbers model identity, not authority.
\* occurrence counts issues independently of every ID chosen by the implementation.
Init == /\ card = [occurrence |-> 1, id |-> 1, gen |-> 1, target |-> 1, phase |-> "open",
                   decision |-> 0, invocation |-> 0, expires |-> 1, retiredRun |-> FALSE]
        /\ pending = [pc |-> "idle", ref |-> 0, known |-> 0, actor |-> "none"]
        /\ output = [actor |-> "none", command |-> "none", checked |-> 0,
                     ref |-> 0, target |-> 0, generation |-> 0, request |-> 0]

\* Input bits represent current server proofs, not an actor hierarchy. The
\* source has already checked reader, identity, tier and named restrictions.
People == {"both", "decider", "stopper", "neither", "unreadable"}
Reader(a) == a # "unreadable"
Decides(a) == Reader(a) /\ a \in {"both", "decider"}
Stops(a) == Reader(a) /\ a \in {"both", "stopper"}
DecisionGuard(a) == Decides(a) \/ (Fault = "conflate" /\ Stops(a))
StopGuard(a) == Stops(a) \/ (Fault = "imply" /\ Decides(a))
Actionable == card.phase \in {"open", "queued", "running"}
Send(a, op, r, g, t, check, req) ==
    output' = [actor |-> a, command |-> op, ref |-> r, generation |-> g,
               target |-> t, checked |-> check, request |-> req]

Control == /\ Actionable
           /\ \E a \in People : StopGuard(a) /\ output.command # "control"
                 /\ Send(a, "control", card.id, card.gen, card.target, card.decision, 0)
           /\ UNCHANGED <<card, pending>>
Decide == /\ card.phase = "open"
          /\ \E a \in People, r \in 1..card.id, g \in 1..card.id, q \in 1..card.id :
               /\ DecisionGuard(a)
               /\ (r = card.id /\ g = card.gen /\ q = card.id) \/ Fault = "lateAnswer"
               /\ Send(a, "decide", r, g, 0, 0, q)
               /\ card' = [card EXCEPT !.phase = "queued",
                     !.decision = IF Fault = "reuseRequest" THEN 1 ELSE q,
                     !.invocation = IF Fault = "reuseInvocation" THEN 1 ELSE card.id]
          /\ UNCHANGED pending
BeginStop == /\ Actionable /\ pending.pc = "idle"
             /\ \E a \in People : StopGuard(a) /\ pending' = [pc |-> "reading", ref |-> card.id, known |-> card.decision, actor |-> a]
             /\ UNCHANGED <<card, output>>
\* The candidate may still say open. Compare request IDs after waiting for
\* the source lock; a revoked Stop-only proof is not a veto by another actor.
Stop == /\ pending.pc = "reading" /\ Actionable
        /\ \E a \in {pending.actor, "unreadable"}, g \in 1..card.id, t \in 1..card.id :
           /\ StopGuard(a) \/ Fault = "frozen"
           /\ (pending.ref = card.id /\ g = card.gen /\ t = card.target) \/ Fault = "retarget"
           /\ Send(a, "stop", pending.ref, g, t,
                   IF Fault = "snapshot" THEN pending.known ELSE card.decision, 0)
           /\ card' = [card EXCEPT !.phase = CASE @ = "open" -> "cancelled"
                                             [] @ = "queued" -> "stopped"
                                             [] OTHER -> "aborted"]
           /\ pending' = [pending EXCEPT !.pc = "consumed"]
Revoke == /\ pending.pc = "reading" /\ Actionable
          /\ pending' = [pending EXCEPT !.pc = "consumed"]
          /\ Send("unreadable", "refused", pending.ref, 0, 0, 0, 0)
          /\ UNCHANGED card
\* A second, independent authorized Stop can win while the first waits.
EarlierStop == /\ card.occurrence = 1 /\ card.phase \in {"open", "queued"}
               /\ card' = [card EXCEPT !.phase = IF @ = "open" THEN "cancelled" ELSE "stopped"]
               /\ Send("both", "stop", 1, 1, 1, card.decision, 0)
               /\ UNCHANGED pending
Run == /\ card.phase = "queued"
       /\ card' = [card EXCEPT !.phase = "running"]
       /\ UNCHANGED <<pending, output>>
Reissue == /\ card.occurrence = 1
           /\ card.phase \in {"cancelled", "stopped"} \/ (Fault = "revive" /\ card.phase = "aborted")
           /\ card' = [occurrence |-> card.occurrence + 1, phase |-> "open",
                    id |-> IF Fault = "reuseRef" THEN 1 ELSE 2,
                    gen |-> IF Fault = "reuseGen" THEN 1 ELSE 2,
                    target |-> IF Fault = "reuseTarget" THEN 1 ELSE 2,
                    expires |-> IF Fault = "extend" THEN 2 ELSE card.expires, retiredRun |-> card.phase = "aborted",
                    decision |-> IF Fault = "carry" THEN card.decision ELSE 0, invocation |-> 0]
           /\ Send("both", "reissue", 2, 2, 2, 0, 0)
           /\ pending' = IF pending.pc = "reading" THEN pending ELSE [pending EXCEPT !.pc = "idle"]
\* A still-authorized request with the full OLD key sees its tombstone.
\* It is not a command to the successor. Exercise arrival during its run.
OldReceipt == /\ pending.pc = "reading" /\ pending.ref # card.id /\ card.phase = "running"
              /\ pending' = [pending EXCEPT !.pc = "consumed"]
              /\ Send(pending.actor, "oldReceipt", 1, 1, IF Fault = "wrongReceipt" THEN 2 ELSE 1, 0, 0)
              /\ UNCHANGED card
Next == Control \/ Decide \/ BeginStop \/ Stop \/ Revoke \/ EarlierStop \/ Run \/ Reissue \/ OldReceipt
DecisionRights == output.command # "decide" \/ Decides(output.actor)
StopRights == output.command \notin {"stop", "control", "oldReceipt"} \/ Stops(output.actor)
ExactStop == /\ output.command \in {"stop", "control"} =>
                  (output.ref = card.id /\ output.generation = card.gen /\ output.target = card.target)
             /\ output.command = "oldReceipt" =>
                  (card.occurrence = 2 /\ output.ref = 1 /\ output.generation = 1 /\ output.target = 1)
ExactAnswer == output.command # "decide" \/ (output.ref = card.id /\ output.generation = card.gen /\ output.request = card.id)
LockedRequest == output.command # "stop" \/ output.checked = card.decision
FreshGrant == card.phase # "open" \/ (card.decision = 0 /\ card.invocation = 0)
FreshIdentity == /\ card.id = card.occurrence /\ card.gen = card.occurrence /\ card.target = card.occurrence
                 /\ output.command = "reissue" => (output.ref = card.occurrence /\ output.generation = card.occurrence
                                                    /\ output.target = card.occurrence)
                 /\ card.phase \in {"queued", "running", "stopped", "aborted"} =>
                        (card.decision = card.occurrence /\ card.invocation = card.occurrence)
OriginalExpiry == card.expires = 1
UndispatchedOnly == ~card.retiredRun
NoRevocation == ~(output.command = "refused" /\ card.phase = "running")
NoStopOnly == ~(output.actor = "stopper" /\ output.command = "stop" /\ card.phase = "aborted")
NoDecisionOnly == ~(output.actor = "decider" /\ output.command = "decide")
NoRefreshed == ~(pending.known = 0 /\ output.command = "stop" /\ output.checked = 1 /\ pending.pc = "consumed")
NoStalePress == ~(output.command = "oldReceipt" /\ card.phase = "running" /\ card.invocation = 2)
============================================================================
