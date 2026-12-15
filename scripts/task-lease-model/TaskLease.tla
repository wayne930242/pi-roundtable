----------------------------- MODULE TaskLease -----------------------------
\* One open task, one live assignment and one conversation. The two local
\* attempts use distinct ids. A rival is a separate ledger publisher.
CONSTANTS Input, Availability, Rival, Restart, Stop, Edits, Outcomes,
          ExactVeto, Recover, Fault

ASSUME /\ Input \in {"run", "handoff", "confirmed"}
       /\ {Availability, Rival, Restart, Stop, Edits, Outcomes, ExactVeto, Recover} \subseteq BOOLEAN
       /\ Restart => Stop

VARIABLES stage, turn, agent, renamed, versionOK, lease, card, stop,
          host, lost, proof, event

Quiet == [op |-> "none", prior |-> "", token |-> "", status |-> "", priorStop |-> ""]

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
\* The Web turn key and the Stop key are independent. The busy turn key
\* already shows working before publication; the Stop key never hides input.
Busy == Local /\ stage \notin {"ready", "done"}
PendingStop == stop \in {"asked", "askedOnFirst"}

\* Snapshot the fact at the effect, not the lease after some later action.
Emit(op) == event' = [op |-> op, prior |-> stage, token |-> lease,
                       status |-> card, priorStop |-> stop]
Emitted(op) == event.op = op

\* The entry is an already permitted message, a generated handoff, or a
\* message which actually matched a held approval. A retry is new text.
Record ==
    /\ stage = "ready" \/ CanRetry
    /\ stage' = "recorded" /\ turn' = IF stage = "ready" THEN "first" ELSE "fresh"
    /\ versionOK' = TRUE /\ stop' = IF PendingStop THEN stop ELSE "none"
    /\ event' = Quiet
    /\ UNCHANGED <<agent, renamed, lease, card, host, lost, proof>>

Publish ==
    /\ Local /\ Available
    /\ stage = "recorded" \/ (Fault = "replay" /\ CanRetry)
    /\ turn' = IF stage = "recorded" THEN turn ELSE "fresh"
    /\ stage' = "published" /\ card' = "active" /\ lease' = turn'
    /\ Emit("publish")
    /\ UNCHANGED <<agent, renamed, versionOK, stop, host, lost, proof>>

\* The post-publication callback awaits the Web recheck and core lookup.
BeginLookup ==
    /\ Local /\ stage = "published" /\ Available
    /\ stage' = "checking" /\ event' = Quiet
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

\* ExactVeto is a proposed linearization point, not an earlier async read.
Admit == /\ Available /\ (versionOK \/ Fault = "skipRevision")
         /\ (~ExactVeto \/ lease = turn)
         /\ ~(Fault = "rejectLabel" /\ renamed)
         /\ ~(Fault = "cancelOnMiss" /\ stop = "miss")
DispatchMode == IF Fault = "grantHandoff" /\ Mode = "handoff" THEN "confirmed" ELSE Mode

\* Last successful live read, synchronous veto and invocation of answerTask.
\* An unavailable assignment can also fail before the last read.
Dispatch ==
    /\ Local /\ (stage = "checking" \/ (stage = "published" /\ ~Available))
    /\ stage' = IF Admit THEN "sent" ELSE "refused"
    /\ Emit(IF Admit THEN DispatchMode ELSE "refuse")
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

RegisterRuntime ==
    /\ Local /\ stage = "sent"
    /\ stage' = "running" /\ event' = Quiet
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

Return ==
    /\ Local /\ stage = "running"
    /\ stage' \in IF stop = "ack" /\ Fault # "ignoreStop" THEN {"aborted"}
                 ELSE IF Outcomes THEN {"reply", "held", "failed"} ELSE {"reply"}
    /\ event' = Quiet
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, host, lost, proof>>

\* The successful transaction appends the answer and its files together.
\* A refusal, error or abort can finish the card but writes no answer.
Answer == stage \in {"reply", "held"}
Accept == /\ Available
          /\ \/ lease = turn \/ Fault = "skipSettlementFence"
             \/ Fault = "finishWithoutLease" /\ ~Answer /\ lease = "none"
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
    /\ Stop /\ Online /\ Available /\ (Busy \/ Working) /\ stop = "none" /\ turn = "first"
    \* Remember the original target for the witness only. Runtime Stop uses the channel.
    /\ stop' = IF lease = "first" THEN "askedOnFirst" ELSE "asked"
    /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, lease, card, host, lost, proof>>

HandleStop ==
    /\ Online /\ PendingStop /\ Available
    /\ stop' = IF stage = "running" \/ Fault = "falseAck" THEN "ack" ELSE "miss"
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
    /\ host' = "back" /\ stage' = "done" /\ Emit("reboot")
    /\ UNCHANGED <<turn, agent, renamed, versionOK, lease, card, stop, lost, proof>>

\* Exercise the actual Stop route first on an active card. Confirmation is
\* separate evidence about a particular dead runner, never inferred from Stop.
Inspect ==
    /\ host = "back" /\ Available /\ (~Working \/ stop = "miss")
    /\ host' = "observed"
    /\ proof' \in IF lease = lost THEN {"none", lost} ELSE {"none"}
    /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, lease, card, stop, lost>>

\* Proposed recovery rechecks the exact lease at the write, not just when
\* gathering evidence. A new publisher can interleave between the two.
Reclaim == /\ Recover
           /\ \/ Working /\ (Fault = "trustAbsence" \/
                             (proof # "none" /\ (lease = proof \/ Fault = "skipCompare")))
              \/ Fault = "sweep" /\ card \in {"waiting", "blocked"}
Refresh ==
    /\ host = "observed" /\ Available
    /\ host' = "checked" /\ Emit("refresh")
    /\ lease' = IF Reclaim THEN "none" ELSE lease
    /\ card' = IF Reclaim THEN "stopped" ELSE card
    /\ UNCHANGED <<stage, turn, agent, renamed, versionOK, stop, lost, proof>>

Next == Record \/ Publish \/ BeginLookup \/ Dispatch \/ RegisterRuntime \/ Return \/ Finish
        \/ Relabel \/ EditTask \/ Archive \/ Restore \/ TakeOver
        \/ RequestStop \/ HandleStop \/ Crash \/ Reboot \/ Inspect \/ Refresh

\* Rules read the last emitted effect before any later step can obscure it.
Sent == event.op \in {"run", "confirmed", "handoff"}
DispatchCurrent == Sent => event.token = turn
LiveRevision == Sent => Available /\ versionOK
KeepApproval == Sent => event.op = Mode
NoFalseVeto == Emitted("refuse") => ~(Available /\ versionOK /\ event.token = turn)
HonestStop == Emitted("stop") => ((stop = "ack") = (event.prior = "running"))
\* Only the first submission can issue Stop in this model. Its identity
\* exists at Record, even before the lease or a runtime is visible.
StopBound == Emitted("stop") /\ stop = "ack" => turn = "first" /\ event.token = turn
CancelPending == Emitted("stop") /\ turn = "first"
                 /\ (event.prior = "recorded" \/
                     (event.prior \in {"published", "checking"} /\ event.token = turn))
                 => stop = "cancel"
StoppedNoReply == Emitted("append") => event.priorStop # "ack"
ReplyAndFilesCurrent == Emitted("append") => event.token = turn /\ Available
UnchangedCard == lease = event.token /\ card = event.status
Settlement == event.op \in {"append", "finish", "ignored"}
\* Even a stale abort that would write the same status must be rejected.
SettlementFenced == Settlement /\ (~Available \/ event.token # turn)
                    => Emitted("ignored") /\ UnchangedCard
ProtectReplacement == Settlement /\ event.token = "other" => UnchangedCard
NoReplay == Emitted("publish") => event.prior = "recorded"
PreserveSettled == event.op \in {"archive", "restore", "refresh"} /\ event.status # "active"
                   => card = event.status
KnownDead == proof # "none" /\ proof = lost /\ event.token = proof
NoUnsafeRecovery == Emitted("refresh") /\ event.status = "active" /\ ~KnownDead
                    => UnchangedCard
NoStrandedCard == Emitted("refresh") /\ KnownDead => CanRetry /\ lease = "none"

\* Negated reachability goals. Only witness configs ask TLC to break them.
EarlyStop == ~(Emitted("stop") /\ stage = "recorded" /\ stop = "miss")
DelayedStop == ~(Emitted("stop") /\ event.priorStop = "askedOnFirst" /\ stop = "ack"
                 /\ agent = "restored" /\ turn = "fresh")
MissThenRun == ~(Sent /\ stop = "miss")
RenameThenRun == ~(Sent /\ renamed /\ turn = "first")
LateReplyRejected == ~(Emitted("ignored") /\ event.prior = "reply" /\ event.token = "other")
StaleAbortRejected == ~(Emitted("ignored") /\ event.prior = "aborted" /\ agent = "restored"
                        /\ card = "stopped" /\ event.token = "none")
VetoRestored == ~(Emitted("refuse") /\ versionOK /\ agent = "restored" /\ event.token = "none")
FreshAfterRestore == ~(Emitted("append") /\ turn = "fresh" /\ agent = "restored")
FreshAfterLoss == ~(Emitted("append") /\ turn = "fresh" /\ proof = "first" /\ agent = "active")
CrashBeforePublish == ~(host = "down" /\ stage = "recorded")
CrashInRuntime == ~(host = "down" /\ stage = "running" /\ lost = "first")
CrashBeforeCommit == ~(host = "down" /\ stage = "reply" /\ lost = "first")
RestartAfterCommit == ~(Emitted("reboot") /\ card = "idle" /\ event.prior = "done")
LiveElsewhere == ~(Emitted("refresh") /\ lease = "other" /\ lost = "none" /\ Working)
KeepBlocked == ~(Emitted("refresh") /\ card = "blocked")
KeepWaiting == ~(Emitted("refresh") /\ card = "waiting")
=============================================================================
