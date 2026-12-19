--------------------------- MODULE RoomAdmission ---------------------------
EXTENDS Naturals, Sequences

CONSTANTS Design, Fixes, Family, Pause, DelayVeto, AcceptOld, BypassFinal,
          ReuseRender, RepeatHost, SwapDesk, LoseWaiting, LoseNotice, SharedQueue, EraseNewer
VARIABLES s, emitted

\* dispatch = c5b21369, intake = edcff5bc. Only the proposal preserves the
\* refresh token while fencing the old subscription's work at leave intake.
Intake == Design = "intake" \/ (Design = "proposal" /\ "tickets" \in Fixes)
Preserve == Design = "proposal" /\ "hold" \in Fixes
EarlyJoin == Family \in {"join-leave", "join-close", "join-rejoin"}
SlowGrant == Family \in {"read-empty", "read-member", "race"}
Cross == EarlyJoin \/ SlowGrant \/ Family \in {"joined", "render", "late-gate", "login-stop", "small"}
Retire == Family \in {"depart", "disconnect", "renew", "overtake"}
InitiallyIn == ~(EarlyJoin \/ Family \in {"read-empty", "late-gate"})
JoinAgain == Family \in {"renew", "overtake"}

\* h and d are source obligations, not observations of a queue. old represents
\* the original blocked card renderer. 1 and 2 identify successive joins.
Empty == [host |-> <<>>, desk |-> <<>>, peer |-> <<>>, notice |-> 0, stale |-> FALSE]
Init ==
    /\ s = [phase |-> IF Cross THEN "start" ELSE "ready", first |-> "idle", later |-> "idle",
            open |-> TRUE, member |-> InitiallyIn, gated |-> FALSE, fenced |-> FALSE,
            action |-> IF EarlyJoin THEN "join" ELSE "leave",
            ticket |-> FALSE, join |-> 0, old |-> Family = "old-work", cancelled |-> FALSE,
            latest |-> 0, pending |-> {}, hold |-> 0,
            truth |-> IF InitiallyIn THEN "yes" ELSE "none", memo |-> IF InitiallyIn THEN "yes" ELSE "none",
            h |-> <<>>, d |-> <<>>, hq |-> <<>>, dq |-> <<>>, host |-> <<>>, desk |-> <<>>,
            peerDue |-> <<>>, peer |-> <<>>, peerQueue |-> <<>>, notice |-> 0, due |-> 0]
    /\ emitted = Empty

Added(a, b) == SubSeq(b, Len(a) + 1, Len(b))
Record(t, stale) ==
    /\ s' = t
    /\ emitted' = [host |-> Added(s.host, t.host), desk |-> Added(s.desk, t.desk),
                   peer |-> Added(s.peer, t.peer), notice |-> t.notice - s.notice, stale |-> stale]
Write(t) == Record(t, FALSE)
Ready(t) == t.open /\ t.member /\ ~t.gated /\ ~t.fenced
Allowed(t) == Ready(t) /\ t.memo = "yes"
Desk(t, items) ==
    IF ~Ready(t) THEN t
    ELSE IF t.hold # 0 THEN [t EXCEPT !.dq = @ \o items]
    ELSE IF Allowed(t) \/ BypassFinal THEN [t EXCEPT !.desk = @ \o items] ELSE t
Enqueue(t, item) == IF Ready(t) THEN [t EXCEPT !.hq = Append(@, item)] ELSE t
HostWork == s.hq # <<>> /\ s.hold = 0
Drain ==
    /\ HostWork
    /\ LET job == Head(s.hq)
           batch == IF RepeatHost THEN <<job, job>> ELSE <<job>>
       IN Write([s EXCEPT !.hq = Tail(@), !.host = IF Allowed(s) \/ BypassFinal THEN @ \o batch ELSE @])
PeerWork == s.peerQueue # <<>> /\ (~SharedQueue \/ s.hold = 0)
PeerDrain ==
    /\ PeerWork
    /\ Write([s EXCEPT !.peer = Append(@, Head(s.peerQueue)), !.peerQueue = Tail(@)])

\* A per-room drop does not invalidate a principal's memo or stop the kind call.
Cancel(t, keep) == [t EXCEPT !.join = 0, !.cancelled = TRUE, !.hq = <<>>, !.dq = <<>>,
                              !.hold = IF keep THEN @ ELSE 0]
Leave(t) == Cancel([t EXCEPT !.member = FALSE, !.fenced = FALSE], FALSE)
Close(t) == Cancel([t EXCEPT !.open = FALSE, !.ticket = FALSE, !.fenced = FALSE], FALSE)
Capture(t) == IF Intake THEN Cancel([t EXCEPT !.fenced = TRUE], Preserve) ELSE t
Invalidate(t) ==
    [t EXCEPT !.latest = @ + 1, !.pending = @ \cup {t.latest + 1}, !.truth = "wait",
              !.memo = IF DelayVeto THEN @ ELSE "wait", !.hold = t.latest + 1,
              !.hq = IF LoseWaiting THEN <<>> ELSE @, !.dq = IF LoseWaiting THEN <<>> ELSE @]
Refresh ==
    /\ ~Cross /\ s.latest = 0
    /\ IF Family = "after" THEN s.phase = "refused" ELSE s.phase = "ready"
    /\ Write(Invalidate(s))
Obsolete ==
    /\ Family = "old-work" /\ s.phase = "ready" /\ s.hold = 1 /\ s.hq = <<>>
    /\ Write(Desk(Enqueue(s, "old"), <<"withdrawn", "close">>))
Replace ==
    /\ s.latest = 1 /\ s.pending = {1}
    /\ CASE Family = "before" -> s.phase = "ready"
         [] Family = "restore" -> s.phase = "refused"
         [] Family = "between" -> s.phase = "one" /\ ~HostWork
         [] Family = "mixed" -> s.phase \in {"ready", "login", "gate", "refused", "visible", "lifted", "one", "closed", "two"}
         [] OTHER -> FALSE
    /\ Write(Invalidate(s))

\* On refusal the gate remains up, the leave ticket clears, membership survives.
\* Visibility rechecks login and the gate. Only the transition off replays.
IntendLeave ==
    /\ s.phase = "ready"
    /\ CASE Family = "after" -> s.latest = 0
         [] Family = "before" -> s.latest = 2
         [] Family = "mixed" -> s.latest \in {1, 2}
         [] OTHER -> s.latest = 1
    /\ Family # "old-work" \/ s.hq = <<"old">>
    /\ Write(Capture([s EXCEPT !.phase = "login"]))
Login == /\ s.phase = "login" /\ Write([s EXCEPT !.phase = "gate"])
Refuse == /\ s.phase = "gate" /\ Write([s EXCEPT !.phase = "refused", !.gated = TRUE, !.fenced = FALSE])
Visibility ==
    /\ s.phase = "refused" /\ s.latest > 0
    /\ Family # "restore" \/ s.latest = 2
    /\ Family # "gated" \/ s.pending = {}
    /\ Write([s EXCEPT !.phase = "visible"])
Lift ==
    /\ s.phase = "visible"
    /\ LET t == [s EXCEPT !.phase = "lifted", !.gated = FALSE, !.d = IF s.member THEN <<"open">> ELSE <<>>]
       IN Write(Desk(t, <<"open">>))
Post ==
    /\ s.phase = "lifted"
    /\ LET t == [s EXCEPT !.phase = "one", !.h = IF s.member THEN <<"one">> ELSE <<>>,
                         !.peerDue = IF Family = "independent" THEN <<"new">> ELSE <<>>,
                         !.peerQueue = IF Family = "independent" THEN <<"new">> ELSE <<>>]
       IN Write(Enqueue(t, "one"))
ClosePrompt ==
    /\ s.phase = "one" /\ Family \in {"pair", "before", "restore", "between", "mixed"}
    /\ Family # "between" \/ s.latest = 2
    /\ Write(Desk([s EXCEPT !.phase = "closed", !.d = IF s.member THEN Append(@, "close") ELSE @], <<"close">>))
SecondPost ==
    /\ s.phase = "closed"
    /\ Write(Enqueue([s EXCEPT !.phase = "two", !.h = IF s.member THEN Append(@, "two") ELSE @], "two"))

\* No fairness: pauses can remain unresolved. A release flushes ordinary
\* callbacks inline; host jobs drain separately, one publication at a time.
CanAnswer ==
    CASE Family = "mixed" -> s.phase # "ready"
      [] Family = "gated" -> s.phase = "refused"
      [] Family \in {"pair", "before", "restore", "between"} -> s.phase = "two" /\ ~HostWork
      [] Retire -> s.phase = "gone"
      [] OTHER -> s.phase = "one" /\ ~HostWork /\ ~PeerWork
Settle(t, answer) ==
    LET r == [t EXCEPT !.memo = answer, !.hold = 0, !.dq = <<>>]
        queue == IF SwapDesk /\ Len(t.dq) = 2 THEN <<t.dq[2], t.dq[1]>> ELSE t.dq
        revoked == t.member /\ t.open /\ ~t.gated
    IN IF answer = "yes" THEN Desk(r, queue)
       ELSE Leave([r EXCEPT !.notice = IF revoked /\ ~LoseNotice THEN @ + 1 ELSE @])
Answer(n, answer) ==
    /\ ~Cross /\ n \in s.pending /\ CanAnswer
    /\ ~(Retire \/ Family = "old-work") \/ answer = "yes"
    /\ LET current == n = s.latest
           due == current /\ answer = "no" /\ s.open /\ s.member /\ ~s.gated
           t == [s EXCEPT !.pending = @ \ {n}, !.truth = IF current THEN answer ELSE @,
                          !.due = IF due THEN @ + 1 ELSE @]
       IN Write(IF current \/ AcceptOld THEN Settle(t, answer) ELSE t)

\* Real exit after the gate lifts, possibly followed by a join that consumes
\* a stalled leave. The old prompt is withdrawn and a different one opens.
Exit ==
    /\ Retire /\ s.phase = "one" /\ ~HostWork
    /\ LET t == [s EXCEPT !.phase = "leaving", !.d = <<>>, !.h = <<>>]
       IN Write(IF Family = "disconnect" THEN Close(t) ELSE Capture(t))
Admit ==
    /\ s.phase = "leaving"
    /\ LET t == IF s.open THEN Leave(s) ELSE s
           overtake == Family = "overtake"
       IN Write([t EXCEPT !.phase = IF Family = "renew" THEN "left" ELSE "gone",
                          !.first = IF overtake THEN "late" ELSE @, !.join = IF overtake THEN 2 ELSE 0])
NewJoin ==
    /\ s.phase = "left"
    /\ Write([s EXCEPT !.phase = "gone", !.join = 2])
Renew ==
    /\ s.phase = "gone" /\ s.join = 2 /\ s.memo = "yes"
    /\ LET t == [s EXCEPT !.phase = "fresh", !.join = 0, !.member = TRUE, !.d = <<"fresh">>]
       IN Write(Desk(t, <<"fresh">>))
LateLeave ==
    /\ s.phase = "fresh" /\ s.first = "late"
    /\ Write([s EXCEPT !.first = "retired"])
FreshPost ==
    /\ s.phase = "fresh" /\ s.first # "late"
    /\ Write(Enqueue([s EXCEPT !.phase = "done", !.h = <<"new">>], "new"))

\* Crossing families isolate the two actual orders of concurrent callbacks.
\* The first frame is paused at one chosen boundary. Later frames can reach
\* dispatch first. The old render was started before the first leave arrived.
FirstFrame ==
    /\ s.phase = "start"
    /\ LET t == [s EXCEPT !.phase = "cross", !.first = "login", !.ticket = TRUE,
                          !.old = Family = "render"]
       IN Write(IF EarlyJoin THEN t ELSE Capture(t))
StartLookup ==
    /\ SlowGrant /\ s.member /\ s.phase = "cross" /\ s.first = Pause /\ s.latest = 0
    /\ Write(Invalidate(s))
LaterFrame ==
    /\ s.phase = "cross" /\ s.first = Pause /\ s.later = "idle" /\ Family # "login-stop"
    /\ ~SlowGrant \/ ~s.member \/ s.latest = 1
    /\ LET t == [s EXCEPT !.later = "login"]
       IN Write(IF Family = "join-close" THEN Close([t EXCEPT !.later = "done"])
                ELSE IF EarlyJoin THEN Capture([t EXCEPT !.ticket = ~Intake]) ELSE t)
LaterLogin == /\ s.later = "login" /\ Write([s EXCEPT !.later = "gate"])
LaterGate ==
    /\ s.later = "gate"
    /\ IF EarlyJoin THEN Write(Leave([s EXCEPT !.later = IF Family = "join-rejoin" THEN "again" ELSE "done"]))
       ELSE LET consume == Intake /\ s.fenced
                t == IF consume THEN Leave([s EXCEPT !.ticket = FALSE]) ELSE s
            IN Write([t EXCEPT !.later = "read", !.join = 2,
                               !.truth = IF Family = "read-empty" THEN "wait" ELSE @,
                               !.memo = IF Family = "read-empty" THEN "wait" ELSE @])
\* HostAccess.#ask returns the same promise to both handlers only when the
\* first join was already at read. Its earlier waiter runs with token 2 live.
SharedRead == Family = "join-rejoin" /\ Pause = "read"
RejoinFrame == /\ s.later = "again" /\ Write([s EXCEPT !.later = "read", !.join = 2])
Grant(t, id) ==
    IF t.join # id THEN IF EraseNewer /\ id = 1 THEN [t EXCEPT !.join = 0] ELSE t
    ELSE Desk([t EXCEPT !.member = TRUE, !.join = 0, !.truth = "yes", !.memo = "yes"], <<"open">>)
LaterGrant ==
    /\ s.later = "read"
    /\ ~(SlowGrant \/ SharedRead) \/ s.first = "done" \/ Family = "race"
    /\ LET t == [s EXCEPT !.later = "done", !.d = <<"open">>, !.truth = "yes", !.memo = "yes",
                          !.hold = 0, !.pending = {}]
       IN Write(Grant(t, 2))
FinishRender ==
    /\ s.old
    /\ s.later = "done" \/ (Family = "old-work" /\ s.phase = "one" /\ s.truth = "yes" /\ ~HostWork)
    /\ LET send == (~s.cancelled \/ ReuseRender) /\ Allowed(s)
       IN Record([s EXCEPT !.old = FALSE, !.host = IF send THEN Append(@, "old") ELSE @], send)
Resume == s.first # Pause \/ Family = "login-stop" \/ (Family = "race" /\ s.later # "idle") \/
          (IF SlowGrant \/ SharedRead THEN s.later = "read" ELSE s.later = "done" /\ ~s.old)
FirstLogin ==
    /\ s.first = "login" /\ Resume
    /\ Write([s EXCEPT !.first = IF Family = "login-stop" THEN "closing" ELSE "gate"])
TransportClose == /\ s.first = "closing" /\ Write(Close([s EXCEPT !.first = "done", !.later = "done"]))
FirstGate ==
    /\ s.first = "gate" /\ Resume
    /\ LET t == [s EXCEPT !.first = "done", !.ticket = FALSE]
       IN Write(IF Family = "late-gate" THEN [t EXCEPT !.gated = TRUE]
                ELSE IF Intake /\ ~s.ticket THEN t
                ELSE IF EarlyJoin THEN [t EXCEPT !.first = "read", !.join = 1]
                ELSE Leave(t))
FirstGrant ==
    /\ s.first = "read" /\ Resume
    /\ LET t == [s EXCEPT !.first = "done", !.truth = "yes", !.memo = "yes"]
       IN Record(Grant(t, 1), s.join = 1)
LiftAgain ==
    /\ Family = "late-gate" /\ s.gated
    /\ Write(Desk([s EXCEPT !.gated = FALSE, !.d = Append(@, "open")], <<"open">>))
Finished == s.first = "done" /\ s.later = "done" /\ ~s.gated
ExpectJoin == Family \notin {"join-close", "join-leave", "login-stop"}
NewPost ==
    /\ s.phase = "cross" /\ Finished
    /\ LET t == [s EXCEPT !.phase = "done", !.h = IF ExpectJoin THEN <<"new">> ELSE <<>>]
       IN Write(Enqueue(t, "new"))

Next == \/ Refresh \/ Obsolete \/ Replace \/ IntendLeave \/ Login \/ Refuse \/ Visibility \/ Lift
        \/ Post \/ ClosePrompt \/ SecondPost \/ Drain \/ PeerDrain
        \/ \E n \in {1,2}, answer \in {"yes", "no"} : Answer(n, answer)
        \/ Exit \/ Admit \/ NewJoin \/ Renew \/ LateLeave \/ FreshPost
        \/ FirstFrame \/ StartLookup \/ LaterFrame \/ LaterLogin \/ LaterGate \/ RejoinFrame \/ LaterGrant
        \/ FirstLogin \/ FirstGate \/ FirstGrant \/ TransportClose \/ FinishRender \/ LiftAgain \/ NewPost

\* Only plain TLC sizing uses AuditNext. Reject a family cut short by a bad
\* guard. This stutter adds no state and does not force an external answer.
Complete ==
    /\ s.pending = {} /\ ~s.old /\ s.hold = 0
    /\ s.hq = <<>> /\ s.dq = <<>> /\ s.peerQueue = <<>>
    /\ CASE Cross \/ JoinAgain -> s.phase = "done"
         [] Retire -> s.phase = "gone"
         [] Family \in {"pair", "before", "restore", "between", "mixed"} -> s.phase = "two"
         [] OTHER -> s.phase = "one"
AuditNext == Next \/ (Complete /\ UNCHANGED <<s, emitted>>)

Prefix(x, y) == Len(x) <= Len(y) /\ x = SubSeq(y, 1, Len(x))
VetoNow == s.truth = "wait" => s.memo # "yes"
LatestWins == /\ s.truth # "wait" => s.memo = s.truth
              /\ (~Cross /\ ~Retire) => (s.member = (s.truth # "no"))
GrantedAtSend == (emitted.host # <<>> \/ emitted.desk # <<>>) => Ready(s) /\ s.truth = "yes"
NoRevival == ~emitted.stale
HostOrder == Prefix(s.host, s.h) /\ Prefix(s.peer, s.peerDue)
DeskOrder == Prefix(s.desk, s.d)
Owed == CASE Cross -> Finished /\ ExpectJoin
          [] Retire -> JoinAgain /\ s.phase \in {"fresh", "done"}
          [] OTHER -> s.truth = "yes" /\ ~s.gated /\ ~s.fenced
HostDrained == /\ (Owed /\ ~HostWork) => s.host = s.h
               /\ ~PeerWork => s.peer = s.peerDue
DeskDrained == Owed => s.desk = s.d
\* Diagnostics: not new rules for who may read, or for notices during a gate.
Membership == /\ (Cross /\ Finished /\ Family # "login-stop") => (s.member = ExpectJoin)
              /\ (Retire /\ s.phase \in {"left", "gone"}) => ~(s.open /\ s.member)
              /\ (Retire /\ s.phase \in {"fresh", "done"}) => (s.open /\ s.member)
DirectNotice == s.notice = s.due /\ (emitted.notice > 0 => ~s.member /\ ~s.gated /\ s.open)

NoLiftPending == ~(s.phase = "one" /\ s.hold # 0 /\ s.dq = <<"open">> /\ s.hq = <<"one">>)
NoNewerFirst == ~(s.pending = {1} /\ s.latest = 2 /\ Len(s.desk) = 2 /\ Len(s.host) = 2)
NoOlderFirst == ~(s.pending = {2} /\ s.hold = 2 /\ Len(s.dq) = 2 /\ Len(s.hq) = 2)
NoDenied == ~(s.notice = 1 /\ ~s.member /\ s.host = <<>> /\ s.desk = <<>>)
NoGatedDenial == ~(s.gated /\ ~s.member /\ s.truth = "no" /\ s.notice = 0)
NoOtherFirst == ~(s.hold # 0 /\ s.peer = <<"new">>)
NoRenewal == ~(s.host = <<"new">> /\ s.desk = <<"fresh">>)
NoLateLeave == ~(s.first = "login" /\ s.later = "done" /\ s.member /\ ~s.ticket)
NoClosedGrant == ~(~s.open /\ s.first = "done" /\ ~s.member)
NoEarlierWaiter == ~(s.first = "done" /\ s.later = "read" /\ s.memo = "yes" /\ s.join = 2 /\ ~s.member)
NoCleanRelease == ~(s.phase = "one" /\ s.cancelled /\ ~s.old /\ s.desk = <<"open">> /\ s.host = <<"one">>)
NoOvertake == ~(s.first = "retired" /\ s.host = <<"new">> /\ s.desk = <<"fresh">>)
=============================================================================
