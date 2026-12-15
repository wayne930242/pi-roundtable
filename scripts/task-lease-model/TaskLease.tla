----------------------------- MODULE TaskLease -----------------------------
\* One open task, one assignment and one link. The request id exists before
\* publication. The lease and the runner are distinct, one per invocation.
CONSTANTS Input, Availability, Rival, Restart, Stop, Edits, Outcomes, Before,
          Design, Fault

ASSUME /\ Input \in {"run", "handoff", "confirmed"}
       /\ {Availability, Rival, Restart, Stop, Edits, Outcomes, Before} \subseteq BOOLEAN
       /\ Design \in {"today", "proposal", "decided"}

Fixes == CASE Design = "today" -> {}
           [] Design = "proposal" -> {"veto", "recover"}
           [] OTHER -> {"prepublish", "veto", "recover", "bind", "cancel"} \ {Fault}

VARIABLES stage, turn, mode, saved, approval, agent, renamed, versionOK,
          lease, card, revoked, stop, target, helper, progress,
          host, lost, proof, event

Quiet == [op |-> "none", prior |-> "", token |-> "", status |-> "", priorStop |-> "",
          held |-> FALSE, child |-> "none", runner |-> "none", source |-> "none"]
Init ==
    /\ stage = "ready" /\ turn = "first" /\ mode = Input /\ saved = FALSE
    /\ approval = IF Input = "confirmed" THEN "held" ELSE "none"
    /\ agent = "active" /\ renamed = FALSE /\ versionOK = TRUE
    /\ lease = "none" /\ revoked = FALSE
    /\ card = IF Input = "confirmed" THEN "waiting" ELSE "absent"
    /\ stop = "none" /\ target = "unknown" /\ helper = FALSE /\ progress = "none"
    /\ host = "local" /\ lost = "none" /\ proof = "none" /\ event = Quiet

Online == host # "down"
Active(status) == status \in {"active", "writing"}
Working == Active(card)
Available == agent # "away"
Local == host \in {"local", "checked", "recovered", "again"}
CanCompose == Online /\ Available /\ ~Working /\ stage = "done"
CanRetry == CanCompose /\ Local /\ turn = "first"
Busy == Local /\ stage \notin {"ready", "done"}
Requested == stop \in {"asked", "askedOnFirst"}
Looking == stop \in {"looking", "lookingOnFirst"}
PendingStop == Requested \/ Looking

\* Capture effects before any later step can obscure their preconditions.
Effect(op) == [Quiet EXCEPT !.op = op, !.prior = stage, !.token = lease,
               !.status = card, !.priorStop = stop, !.held = (approval = "held")]
Emit(op) == event' = Effect(op)
Emitted(op) == event.op = op

\* Record includes an independent approval judgment. A new submission can
\* decline the held action (an unconfirmed human message) or approve it anew.
Record ==
    /\ stage = "ready" \/ CanRetry
    /\ stage' = "recorded" /\ turn' = IF stage = "ready" THEN "first" ELSE "fresh"
    /\ mode' \in IF stage = "ready" THEN {Input}
                ELSE IF approval = "held" THEN {"run", "confirmed"} ELSE {"run"}
    /\ saved' = TRUE /\ versionOK' = TRUE /\ revoked' = FALSE
    /\ stop' = IF PendingStop THEN stop ELSE "none"
    /\ target' = IF PendingStop THEN target ELSE "unknown"
    \* Only the first turn can be inspected. A second submission still needs
    \* the in-flight Stop, but not the old evidence or the number of refreshes.
    /\ host' = IF host = "again" THEN "recovered" ELSE host
    /\ lost' = "none" /\ proof' = "none" /\ event' = Quiet
    /\ UNCHANGED <<approval, agent, renamed, lease, card, helper, progress>>

Cancelled == stop = "cancel" /\ Fault # "runCancelled"
Withdrawn == Cancelled \/ ("prepublish" \in Fixes /\ revoked)
Withdraw ==
    /\ Local /\ stage = "recorded" /\ Withdrawn
    /\ stage' = "done" /\ saved' = (Fault # "forgetInput") /\ Emit("withdraw")
    /\ UNCHANGED <<turn, mode, approval, agent, renamed, versionOK, lease, card, revoked,
                   stop, target, helper, progress, host, lost, proof>>

Publish ==
    /\ Local /\ Available
    /\ (stage = "recorded" /\ ~Withdrawn)
       \/ (Fault = "replay" /\ CanRetry /\ (host = "recovered" \/ stop = "cancel"))
    \* The replay fault assigns a new id to old text without a new submission.
    /\ turn' = IF stage = "recorded" THEN turn ELSE "fresh"
    /\ revoked' = IF stage = "recorded" THEN revoked ELSE FALSE
    /\ stage' = "published" /\ card' = "active" /\ lease' = turn' /\ Emit("publish")
    /\ UNCHANGED <<mode, saved, approval, agent, renamed, versionOK,
                   stop, target, helper, progress, host, lost, proof>>

BeginLookup ==
    /\ Local /\ stage = "published" /\ Available
    /\ stage' = "checking" /\ event' = Quiet
    /\ UNCHANGED <<turn, mode, saved, approval, agent, renamed, versionOK, lease, card,
                   revoked, stop, target, helper, progress, host, lost, proof>>

\* No await between the final comparison and the invocation. A veto does
\* not pass a previously judged confirmation to the runtime.
Admit == /\ Available /\ (versionOK \/ Fault = "skipRevision")
         /\ ("veto" \notin Fixes \/ lease = turn) /\ ~Cancelled
         /\ ~(Fault = "rejectLabel" /\ renamed)
         /\ ~(Fault = "cancelOnMiss" /\ stop \in {"miss", "earlyMiss"})
DispatchMode == IF Fault = "grantHandoff" /\ mode = "handoff" THEN "confirmed" ELSE mode
Dispatch ==
    /\ Local
    /\ stage = "checking" \/ (stage = "published" /\ ~Available) \/ (Fault = "duplicate" /\ stage = "sent")
    /\ stage' = IF Admit THEN "sent" ELSE IF stop = "cancel" THEN "aborted" ELSE "refused"
    /\ approval' = CASE approval # "held" -> approval
                       [] ~Admit -> IF Fault = "dropHeld" THEN "discarded" ELSE approval
                       [] DispatchMode = "confirmed" \/ Fault = "reuseApproval" -> "executed"
                       [] DispatchMode = "run" /\ Fault # "ignoreDecline" -> "dismissed"
                       [] OTHER -> approval
    /\ Emit(IF Admit THEN DispatchMode ELSE "refuse")
    /\ UNCHANGED <<turn, mode, saved, agent, renamed, versionOK, lease, card, revoked,
                   stop, target, helper, progress, host, lost, proof>>

RegisterRuntime ==
    /\ Local /\ stage = "sent"
    /\ stage' = "running" /\ event' = Quiet
    /\ progress' \in IF ~Outcomes THEN {"none"} ELSE IF progress = "none" THEN {turn} ELSE {progress, turn}
    /\ UNCHANGED <<turn, mode, saved, approval, agent, renamed, versionOK, lease, card,
                   revoked, stop, target, helper, host, lost, proof>>

StartHelper ==
    /\ Stop /\ Local /\ stage = "running" /\ ~helper /\ stop # "ack"
    /\ helper' = TRUE /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, lease,
                   card, revoked, stop, target, progress, host, lost, proof>>

\* One advisory update can arrive after ownership changes or settlement.
Progress ==
    /\ Local /\ progress # "none"
    /\ progress' = "none"
    /\ LET write == Available /\ (lease = progress \/ Fault = "lateProgress")
       IN /\ card' = IF write THEN "writing" ELSE card
          /\ event' = [Effect(IF write THEN "progress" ELSE "ignoredProgress") EXCEPT !.source = progress]
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, lease,
                   revoked, stop, target, helper, host, lost, proof>>

Return ==
    /\ Local /\ stage = "running"
    /\ stage' \in IF stop = "ack" /\ Fault # "ignoreStop" THEN {"aborted"}
                 ELSE IF approval = "held" THEN {"held"}
                 ELSE IF Outcomes THEN {"reply", "held", "failed", "aborted"} ELSE {"reply"}
    /\ helper' = FALSE /\ event' = Quiet
    /\ UNCHANGED <<turn, mode, saved, approval, agent, renamed, versionOK, lease, card,
                   revoked, stop, target, progress, host, lost, proof>>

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
    /\ UNCHANGED <<turn, mode, saved, approval, agent, renamed, versionOK, revoked,
                   stop, target, helper, progress, host, lost, proof>>

Relabel ==
    /\ Edits /\ Local /\ stage \in {"checking", "running"} /\ Available /\ ~renamed
    /\ renamed' = TRUE /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, versionOK, lease, card,
                   revoked, stop, target, helper, progress, host, lost, proof>>

EditTask ==
    /\ Edits /\ Local /\ stage = "checking" /\ versionOK
    /\ versionOK' = FALSE /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, lease, card,
                   revoked, stop, target, helper, progress, host, lost, proof>>

\* An earlier revocation cannot be undone by restoring the same assignment
\* or by publishing an already superseded request for the first time.
Archive ==
    /\ Availability /\ agent = "active" /\ turn = "first" /\ stage # "ready"
    /\ Before \/ stage # "recorded"
    /\ agent' = "away" /\ lease' = "none" /\ revoked' = TRUE
    /\ card' = IF Working THEN "stopped" ELSE card
    /\ Emit("archive")
    /\ UNCHANGED <<stage, turn, mode, saved, approval, renamed, versionOK,
                   stop, target, helper, progress, host, lost, proof>>

Restore ==
    /\ agent = "away"
    /\ agent' = "restored" /\ lease' = "none"
    /\ card' = IF Working THEN "stopped" ELSE card
    /\ Emit("restore")
    /\ UNCHANGED <<stage, turn, mode, saved, approval, renamed, versionOK, revoked,
                   stop, target, helper, progress, host, lost, proof>>

TakeOver ==
    /\ Rival /\ Available /\ turn = "first" /\ ~revoked
    /\ lease = "first" \/ (Before /\ stage = "recorded")
       \/ (host = "recovered" /\ card = "stopped")
    /\ lease' = "other" /\ card' = "active" /\ revoked' = TRUE /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK,
                   stop, target, helper, progress, host, lost, proof>>

OtherFinish ==
    /\ Rival /\ Available /\ lease = "other" /\ stage = "done"
    /\ lease' = "none" /\ card' = "idle" /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, revoked,
                   stop, target, helper, progress, host, lost, proof>>

\* Press and delivery can be separated by a network wait. BeginStop marks
\* entry to an asynchronous lookup; the effect can also be delayed inside it.
RequestStop ==
    /\ (Stop \/ (Restart /\ host = "back")) /\ Online /\ Available /\ (Busy \/ Working) /\ stop = "none"
    /\ target' \in IF Busy THEN {turn, "unknown"} ELSE {"unknown"}
    /\ stop' = IF target' = "first" /\ lease = target' /\ stage = "published"
               THEN "askedOnFirst" ELSE "asked"
    /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, lease,
                   card, revoked, helper, progress, host, lost, proof>>

BeginStop ==
    /\ Requested /\ Available /\ Local /\ target = turn /\ ~revoked /\ Busy
    /\ stop' = IF stop = "askedOnFirst" THEN "lookingOnFirst" ELSE "looking"
    /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, lease,
                   card, revoked, target, helper, progress, host, lost, proof>>

BeforeDispatch(s) == s \in {"recorded", "published", "checking"}
CorrectTarget == target = turn /\ ~revoked /\ (stage = "recorded" \/ lease = turn)
Bound == \/ "bind" \notin Fixes \/ CorrectTarget \/ (Fault = "earlyCheck" /\ Looking)
         \/ Fault = "restartChannel" /\ host = "recovered" /\ target = "first" /\ turn = "fresh"
Cancel == "cancel" \in Fixes /\ Bound /\ BeforeDispatch(stage)
Signal == Bound /\ stage = "running" /\ ~(Fault = "pinDisplay" /\ renamed /\ card = "writing")
HandleStop ==
    /\ Online /\ PendingStop /\ Available
    /\ stop' = CASE Cancel -> "cancel"
                    [] Signal \/ Fault = "falseAck" -> "ack"
                    [] stage = "recorded" -> "earlyMiss"
                    [] OTHER -> "miss"
    /\ event' = [Effect("stop") EXCEPT
                 !.runner = IF Signal THEN turn ELSE "none",
                 !.child = IF helper /\ (Signal \/ Fault = "channelHelper") THEN turn ELSE "none"]
    /\ lease' = IF Signal /\ Fault = "trustAck" THEN "none" ELSE lease
    /\ card' = IF Signal /\ Fault = "trustAck" THEN "stopped" ELSE card
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK,
                   revoked, target, helper, progress, host, lost, proof>>

\* lost is ground truth, not an input to the recovery decision. The observer
\* has no local runtime in either branch, even when the origin is still live.
Crash ==
    /\ Restart /\ host = "local" /\ turn = "first" /\ stage # "ready"
    /\ host' = "down" /\ lost' = IF lease = "first" THEN "first" ELSE "none"
    \* An undelivered Stop is still in transit. A lookup in this process dies with it.
    /\ stop' = IF Requested THEN stop ELSE "none"
    /\ target' = IF Requested THEN target ELSE "unknown"
    /\ helper' = FALSE /\ progress' = "none"
    /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, lease,
                   card, revoked, proof>>

Reboot ==
    /\ host = "down"
    /\ host' = "back" /\ stage' = "done" /\ Emit("reboot")
    /\ UNCHANGED <<turn, mode, saved, approval, agent, renamed, versionOK, lease, card,
                   revoked, stop, target, helper, progress, lost, proof>>

ObserveLive ==
    /\ Restart /\ host = "local" /\ turn = "first" /\ stage = "running" /\ lease = turn
    /\ host' = "back" /\ stage' = "done" /\ stop' = "none" /\ target' = "unknown"
    /\ helper' = FALSE /\ progress' = "none" /\ Emit("observe")
    /\ UNCHANGED <<turn, mode, saved, approval, agent, renamed, versionOK, lease, card,
                   revoked, lost, proof>>

Inspect ==
    /\ host = "back" /\ Available
    /\ host' = "observed" /\ event' = Quiet
    /\ proof' \in IF lost = "first" /\ lease = lost THEN {"none", "first"}
                 ELSE IF Working THEN {"none", "unrelated"} ELSE {"none"}
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, lease,
                   card, revoked, stop, target, helper, progress, lost>>

\* The public lease update also accepts non-active labels without retiring
\* the lease. A delayed update at this boundary tests the status comparison.
LateStatus ==
    /\ Outcomes /\ host = "observed" /\ proof = "first" /\ lease = proof /\ Working
    /\ card' \in {"waiting", "blocked"} /\ event' = Quiet
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK, lease,
                   revoked, stop, target, helper, progress, host, lost, proof>>

Reclaim == /\ "recover" \in Fixes
           /\ Working \/ Fault = "sweep"
           /\ \/ proof = "first" /\ (lease = proof \/ Fault = "skipCompare")
              \/ Fault = "trustAbsence" /\ stop = "miss"
              \/ Fault = "wrongRunner" /\ proof = "unrelated"
Refresh ==
    /\ (host = "observed" \/ (host = "recovered" /\ turn = "first"))
    /\ Available
    /\ host' = IF host = "recovered" THEN "again" ELSE IF Reclaim THEN "recovered" ELSE "checked"
    /\ Emit(IF ~Reclaim THEN "refresh" ELSE IF Fault = "repost" THEN "replace" ELSE "edit")
    /\ lease' = IF Reclaim THEN "none" ELSE lease
    /\ card' = IF Reclaim THEN "stopped" ELSE card
    /\ UNCHANGED <<stage, turn, mode, saved, approval, agent, renamed, versionOK,
                   revoked, stop, target, helper, progress, lost, proof>>

Next == Record \/ Withdraw \/ Publish \/ BeginLookup \/ Dispatch \/ RegisterRuntime
        \/ StartHelper \/ Progress \/ Return \/ Finish \/ Relabel \/ EditTask
        \/ Archive \/ Restore \/ TakeOver \/ OtherFinish \/ RequestStop \/ BeginStop
        \/ HandleStop \/ Crash \/ Reboot \/ ObserveLive \/ Inspect \/ LateStatus \/ Refresh

\* Invariants and negated reachability goals use the same emitted facts.
Sent == event.op \in {"run", "confirmed", "handoff"}
DispatchCurrent == Sent => event.token = turn /\ ~revoked
LiveRevision == Sent => Available /\ versionOK
KeepApproval == Sent => event.op = mode
ValidDecision == Sent /\ mode # "handoff" /\ event.token = turn /\ ~revoked
                 /\ event.priorStop # "cancel" /\ versionOK /\ Available
HeldDisposition == event.held =>
    approval = CASE ~ValidDecision -> "held"
                  [] mode = "confirmed" -> "executed"
                  [] OTHER -> "dismissed"
NoFalseVeto == /\ Emitted("withdraw") => revoked \/ stop = "cancel"
               /\ Emitted("refuse") => ~(Available /\ versionOK /\ event.token = turn
                                          /\ ~revoked /\ event.priorStop # "cancel")

\* Judge against the identity at the press, not the id currently in a map.
Intended == target = turn /\ ~revoked /\ (event.prior = "recorded" \/ event.token = turn)
StopBound == Emitted("stop") /\ (stop \in {"ack", "cancel"} \/ event.runner # "none") => Intended
HelperBound == Emitted("stop") =>
               event.child = IF helper /\ Intended /\ event.prior = "running" THEN target ELSE "none"
HonestStop == Emitted("stop") =>
              /\ (stop = "ack") = (event.runner # "none")
              /\ (Intended /\ event.prior = "running" => event.runner = target)
              /\ (stop = "cancel" => BeforeDispatch(event.prior))
CancelPending == Emitted("stop") /\ Intended /\ BeforeDispatch(event.prior) => stop = "cancel"
NoCancelledRun == Sent => event.priorStop # "cancel"
StoppedNoReply == Emitted("append") => event.priorStop # "ack"
KeepInput == stage # "ready" => saved

ReplyAndFilesCurrent == Emitted("append") => event.token = turn /\ Available
UnchangedCard == lease = event.token /\ card = event.status
AckNotExit == Emitted("stop") /\ stop = "ack" => UnchangedCard
Settlement == event.op \in {"append", "finish", "ignored"}
SettlementFenced == Settlement /\ (~Available \/ event.token # turn)
                    => Emitted("ignored") /\ UnchangedCard
ProtectReplacement == Settlement /\ event.token = "other" => UnchangedCard
ProgressFenced == event.op \in {"progress", "ignoredProgress"} /\ (~Available \/ event.token # event.source)
                  => Emitted("ignoredProgress") /\ UnchangedCard
NoReplay == /\ Emitted("publish") => event.prior = "recorded"
            /\ Sent => event.prior = "checking"

Checked == event.op \in {"refresh", "edit", "replace"}
KnownDead == proof = "first" /\ proof = lost /\ event.token = proof /\ Active(event.status)
PreserveSettled == (Checked \/ event.op \in {"archive", "restore"}) /\ ~Active(event.status)
                   => card = event.status /\ (Checked => lease = event.token)
NoUnsafeRecovery == Checked /\ ~KnownDead => Emitted("refresh") /\ UnchangedCard
NoStrandedCard == Checked /\ KnownDead => CanRetry /\ card = "stopped" /\ lease = "none"
EditInPlace == Checked => ~Emitted("replace") /\ (event.status # card => Emitted("edit"))

\* Witnesses are negated so TLC must exhibit a concrete trace for each one.
EarlyStop == ~(Emitted("stop") /\ target = turn /\ stage = "recorded" /\ stop = "earlyMiss")
DelayedStop == ~(Emitted("stop") /\ event.priorStop = "askedOnFirst" /\ stop = "ack"
                 /\ agent = "restored" /\ turn = "fresh")
HelperRace == ~(Emitted("stop") /\ target = "first" /\ event.priorStop = "lookingOnFirst"
                /\ event.child = "fresh" /\ agent = "restored" /\ stop = "ack")
MissThenRun == ~(Sent /\ stop = "earlyMiss" /\ target = turn)
RenameThenRun == ~(Sent /\ renamed /\ turn = "first")
LateReplyRejected == ~(Emitted("ignored") /\ event.prior = "reply" /\ event.token = "other")
StaleAbortRejected == ~(Emitted("ignored") /\ event.prior = "aborted" /\ agent = "restored"
                        /\ card = "stopped" /\ event.token = "none")
StaleFailureRejected == ~(Emitted("ignored") /\ event.prior = "failed" /\ event.token = "other")
LateProgressRejected == ~(Emitted("ignoredProgress") /\ event.token = "other")
FreshProgressProtected == ~(Emitted("ignoredProgress") /\ event.source = "first" /\ event.token = "fresh")
VetoRestored == ~(Emitted("refuse") /\ versionOK /\ agent = "restored" /\ event.token = "none")
FreshAfterRestore == ~(Emitted("append") /\ turn = "fresh" /\ agent = "restored")
FreshAfterLoss == ~(Emitted("append") /\ turn = "fresh" /\ host = "recovered" /\ agent = "active")
CrashBeforePublish == ~(host = "down" /\ stage = "recorded")
CrashInRuntime == ~(host = "down" /\ stage = "running" /\ lost = "first")
CrashBeforeCommit == ~(host = "down" /\ stage = "reply" /\ lost = "first")
RestartAfterCommit == ~(Emitted("reboot") /\ card = "idle" /\ event.prior = "done")
LiveElsewhere == ~(Emitted("refresh") /\ lease = "first" /\ lost = "none" /\ stop = "miss" /\ Working)
KeepBlocked == ~(Emitted("refresh") /\ card = "blocked" /\ lease = "none")
KeepWaiting == ~(Emitted("refresh") /\ card = "waiting" /\ lease = "none")
StatusChanged == ~(Emitted("refresh") /\ card \in {"waiting", "blocked"} /\ proof = lease /\ lease = "first")

CancelSaved == ~(Emitted("withdraw") /\ saved /\ stop = "cancel" /\ ~revoked /\ card = "absent")
CancelPublished == ~(Emitted("refuse") /\ stop = "cancel" /\ lease = turn /\ versionOK)
BlindMiss == ~(Sent /\ stop = "earlyMiss" /\ target = "unknown" /\ ~revoked)
TooLate == ~(Emitted("stop") /\ stage = "reply" /\ Intended /\ stop = "miss")
BeforeRegistration == ~(Emitted("stop") /\ stage = "sent" /\ Intended /\ stop = "miss")
FreshUnhurt == ~(Emitted("append") /\ turn = "fresh" /\ stop = "miss" /\ target = "first")
HandlerMiss == ~(Emitted("stop") /\ event.priorStop = "lookingOnFirst" /\ target = "first"
                 /\ turn = "fresh" /\ stop = "miss" /\ helper /\ agent = "restored")
ValidStop == ~(Emitted("stop") /\ event.priorStop = "lookingOnFirst" /\ stop = "ack"
               /\ helper /\ renamed /\ card = "writing")
ApprovalVetoed == ~(Emitted("refuse") /\ mode = "confirmed" /\ agent = "restored" /\ approval = "held")
ApprovalCancelled == ~(Emitted("withdraw") /\ mode = "confirmed" /\ stop = "cancel" /\ approval = "held")
ApproveOnce == ~(Sent /\ turn = "first" /\ event.held /\ approval = "executed")
ApproveAgain == ~(Sent /\ turn = "fresh" /\ mode = "confirmed" /\ event.held /\ approval = "executed")
NoImplicitApproval == ~(Sent /\ turn = "fresh" /\ mode = "run" /\ event.held /\ approval # "executed")
RefusalDismissed == ~(Emitted("append") /\ turn = "fresh" /\ mode = "run" /\ agent = "restored"
                      /\ approval = "dismissed" /\ card = "idle")
RestartMiss == ~(Emitted("stop") /\ event.priorStop = "askedOnFirst" /\ target = "first"
                 /\ host = "recovered" /\ turn = "fresh" /\ helper /\ stop = "miss"
                 /\ event.runner = "none" /\ event.child = "none")
UnknownExit == ~(Emitted("refresh") /\ lost = "first" /\ Working /\ lease = lost /\ proof = "none")
StrandedAfterMiss == ~(Emitted("refresh") /\ KnownDead /\ stop = "miss" /\ Working)
RecoverWithoutStop == ~(Emitted("edit") /\ stop = "none" /\ CanRetry)
RecoverAfterMiss == ~(Emitted("edit") /\ stop = "miss" /\ CanRetry)
ReplacementWins == ~(Emitted("refresh") /\ lease = "other" /\ proof = "first" /\ host = "checked")
RecoveryWins == ~(Emitted("refresh") /\ lease = "other" /\ proof = "first" /\ host = "again")
AlreadyRecovered == ~(Emitted("refresh") /\ host = "again" /\ card = "stopped" /\ ~revoked)
=============================================================================
