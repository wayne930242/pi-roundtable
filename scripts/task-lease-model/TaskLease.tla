----------------------------- MODULE TaskLease -----------------------------
\* One open task, one live assignment and one conversation. The two local
\* attempts use distinct ids. A rival is a separate ledger publisher.
CONSTANTS Input, Availability, Rival, Restart, Stop, Edits, Outcomes

VARIABLES stage, turn, agent, renamed, versionOK, lease, card, stop,
          host, lost, proof, event

Quiet == [op |-> "none", prior |-> "", token |-> "", status |-> "", stopped |-> FALSE]

Init ==
    /\ stage = "ready" /\ turn = "first" /\ agent = "active"
    /\ renamed = FALSE /\ versionOK = TRUE /\ lease = "none"
    /\ card = CASE Input = "confirmed" -> "waiting"
                  [] Input = "handoff" -> "absent"
                  [] OTHER -> "idle"
    /\ stop = "none" /\ host = "local" /\ lost = "none" /\ proof = "none"
    /\ event = Quiet

Online == host # "down"
Working == card = "active"   \* running, using-tool and writing
Available == agent # "away"
Local == host \in {"local", "checked"}
Mode == IF turn = "first" THEN Input ELSE "run"
CanCompose == Online /\ Available /\ ~Working /\ stage = "done"
CanRetry == CanCompose /\ Local /\ turn = "first" /\ card = "stopped"
            /\ stop # "asked"

\* Snapshot the fact at the effect, not the lease after some later action.
Emit(op) == event' = [op |-> op, prior |-> stage, token |-> lease,
                       status |-> card, stopped |-> stop = "ack"]
Emitted(op) == event.op = op

\* The entry is an already permitted message, a generated handoff, or a
\* message which actually matched a held approval. A retry is new text.
Record ==
    /\ stage = "ready" \/ CanRetry
    /\ stage' = "recorded" /\ turn' = IF stage = "ready" THEN "first" ELSE "fresh"
    /\ versionOK' = TRUE /\ stop' = "none" /\ event' = Quiet
    /\ UNCHANGED <<agent, renamed, lease, card, host, lost, proof>>

Publish ==
    /\ Local /\ stage = "recorded" /\ Available
    /\ stage' = "published" /\ card' = "active" /\ lease' = turn
    /\ Emit("publish")
    /\ UNCHANGED <<turn, agent, renamed, versionOK, stop, host, lost, proof>>

\* The post-publication callback awaits the Web recheck and core lookup.
BeginLookup ==
    /\ Local /\ stage = "published" /\ Available
    /\ stage' = "checking" /\ event' = Quiet
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

Admit == Available /\ versionOK

\* Last successful live read, synchronous veto and invocation of answerTask.
\* An unavailable assignment can also fail before the last read.
Dispatch ==
    /\ Local /\ (stage = "checking" \/ (stage = "published" /\ ~Available))
    /\ stage' = IF Admit THEN "sent" ELSE "refused"
    /\ Emit(IF Admit THEN Mode ELSE "refuse")
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

RegisterRuntime ==
    /\ Local /\ stage = "sent"
    /\ stage' = "running" /\ event' = Quiet
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

Return ==
    /\ Local /\ stage = "running"
    /\ stage' \in IF stop = "ack" THEN {"aborted"}
                 ELSE IF Outcomes THEN {"reply", "held", "failed"} ELSE {"reply"}
    /\ event' = Quiet
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

\* The successful transaction appends the answer and its files together.
\* A refusal, error or abort can finish the card but writes no answer.
Answer == stage \in {"reply", "held"}
Accept == Available /\ lease = turn
Finish ==
    /\ Local /\ stage \in {"reply", "held", "failed", "aborted", "refused"}
    /\ stage' = "done"
    /\ lease' = IF Accept THEN "none" ELSE lease
    /\ card' = CASE ~Accept -> card
                    [] stage = "reply" -> "idle"
                    [] stage = "held" -> "waiting"
                    [] stage = "aborted" -> "stopped"
                    [] OTHER -> "blocked"
    /\ Emit(IF ~Accept THEN "ignored" ELSE IF Answer THEN "append" ELSE "finish")
    /\ UNCHANGED <<turn, agent, renamed, versionOK, stop, host, lost, proof>>

\* A label edit is not a task revision or a change of generation.
Relabel ==
    /\ Edits /\ Local /\ stage = "checking" /\ Available /\ ~renamed
    /\ renamed' = TRUE /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, versionOK, lease, card, stop, host, lost, proof>>

EditTask ==
    /\ Edits /\ Local /\ stage = "checking" /\ versionOK
    /\ versionOK' = FALSE /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, renamed, lease, card, stop, host, lost, proof>>

\* Definition and affected cards commit together. No task version bump.
Archive ==
    /\ Availability /\ agent = "active" /\ turn = "first"
    /\ stage \notin {"ready", "recorded"}
    /\ agent' = "away" /\ lease' = "none"
    /\ card' = IF Working THEN "stopped" ELSE card
    /\ Emit("archive")
    /\ UNCHANGED <<stage, turn, renamed, versionOK, stop, host, lost, proof>>

Restore ==
    /\ agent = "away"
    /\ agent' = "restored" /\ lease' = "none"
    /\ card' = IF Working THEN "stopped" ELSE card
    /\ Emit("restore")
    /\ UNCHANGED <<stage, turn, renamed, versionOK, stop, host, lost, proof>>

TakeOver ==
    /\ Rival /\ lease = "first" /\ Available
    /\ lease' = "other" /\ card' = "active" /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, stop, host, lost, proof>>

RequestStop ==
    /\ Stop /\ Online /\ Available /\ Working /\ stop = "none" /\ turn = "first"
    /\ stop' = "asked" /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, lease, card, host, lost, proof>>

HandleStop ==
    /\ Online /\ stop = "asked" /\ Available
    /\ stop' = IF stage = "running" THEN "ack" ELSE "miss"
    /\ Emit("stop")
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, lease, card, host, lost, proof>>

\* lost is ground truth for this execution, not a database field. A new
\* process has no local runtime even if another publisher is still alive.
Crash ==
    /\ Restart /\ host = "local" /\ turn = "first" /\ stage # "ready"
    /\ host' = "down" /\ lost' = IF lease = "first" THEN lease ELSE "none"
    /\ stop' = "none" /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, lease, card, proof>>

Reboot ==
    /\ host = "down"
    /\ host' = "back" /\ stage' = "done" /\ event' = Quiet
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, lost, proof>>

\* Exercise the actual Stop route first on an active card. Confirmation is
\* separate evidence about a particular dead runner, never inferred from Stop.
Inspect ==
    /\ host = "back" /\ Available /\ (~Working \/ stop = "miss")
    /\ host' = "observed"
    /\ proof' \in IF lease = lost THEN {"none", lost} ELSE {"none"}
    /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, lease, card, stop, lost>>

Refresh ==
    /\ host = "observed" /\ Available
    /\ host' = "checked" /\ Emit("refresh")
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, lease, card, stop, lost, proof>>

Next == Record \/ Publish \/ BeginLookup \/ Dispatch \/ RegisterRuntime \/ Return \/ Finish
        \/ Relabel \/ EditTask \/ Archive \/ Restore \/ TakeOver
        \/ RequestStop \/ HandleStop \/ Crash \/ Reboot \/ Inspect \/ Refresh

DispatchCurrent == Emitted(Mode) => event.token = turn
NoStrandedCard == Emitted("refresh") /\ proof # "none" /\ event.token = proof
                  => CanCompose
=============================================================================
