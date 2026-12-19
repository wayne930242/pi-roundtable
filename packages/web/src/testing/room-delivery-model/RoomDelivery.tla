----------------------------- MODULE RoomDelivery -----------------------------
EXTENDS Naturals, Sequences

CONSTANTS Design, Fixes, Family, Order, Allow,
          DelayVeto, AcceptOld, BypassFinal, LoseWaiting, RepeatCard, SwapDesk

\* emitted contains room-audience sends only. HostApp's direct revocation
\* signal shares the room_changed wire type but is checked separately in replay.
VARIABLES host, desk, reader, emitted

\* Order is socket traversal (insertion into the open set), not subscribe time.
\* Keep the snapshot names: today is the historical room chain at 18dc480e;
\* proposed with all three fixes is the implemented subscription queue.
People == IF Order = "b" THEN {"b"} ELSE {"a", "b"}
First == IF Order = "ab" THEN "a" ELSE "b"
Pair == Family \in {"single", "dual"}
Overlap == Family \in {"boundary", "replace"}
Fixed(name) == Design = "proposed" /\ name \in Fixes
Split == Fixed("isolate")

\* host and desk are independent source histories, not copies of what arrived.
\* Each initial subscription has identity 1; only the rejoin case creates 2.
\* All work here originates in lifetime 1. No prompt is open on rejoin.
Initial == [life |-> 1, phase |-> "new", tail |-> FALSE,
            latest |-> 0, pending |-> {}, truth |-> "yes", memo |-> "yes",
            hold |-> FALSE, hq |-> <<>>, dq |-> <<>>, h |-> <<>>, d |-> <<>>]
Empty == [h |-> <<>>, d |-> <<>>]
Init == /\ host = <<>> /\ desk = <<>>
        /\ reader = [p \in People |-> Initial]
        /\ emitted = [p \in People |-> Empty]

\* One step may send a batch: releasing a hold calls waiting callbacks inline.
Added(was, now) == SubSeq(now, Len(was) + 1, Len(now))
Write(next) ==
    /\ reader' = next
    /\ emitted' = [p \in People |->
            [h |-> Added(reader[p].h, next[p].h), d |-> Added(reader[p].d, next[p].d)]]
One(p, r) == Write([reader EXCEPT ![p] = r])
Live(r) == r.life \in {1, 2}

\* sockets.deliver checks the audience again, even after asynchronous buttons.
Send(r, h, d) ==
    IF BypassFinal /\ h # <<>> /\ h[1] = "card" THEN [r EXCEPT !.h = @ \o h]
    ELSE IF ~Live(r) THEN r
    ELSE IF r.hold THEN [r EXCEPT !.hq = @ \o h, !.dq = @ \o d]
    ELSE IF r.memo = "yes" THEN [r EXCEPT !.h = @ \o h, !.d = @ \o d]
    ELSE r

\* forget: clear the matching memo and install a replacement hold synchronously.
Invalidate(r) ==
    [r EXCEPT !.latest = @ + 1, !.pending = @ \cup {r.latest + 1},
       !.truth = "wait", !.memo = IF DelayVeto THEN @ ELSE "wait", !.hold = TRUE,
       !.hq = IF LoseWaiting THEN <<>> ELSE @, !.dq = IF LoseWaiting THEN <<>> ELSE @]
Refresh ==
    /\ Family \in {"single", "dual", "small", "drop", "mixed"}
    /\ reader["b"].latest = 0
    /\ Write([p \in People |-> IF Family \in {"dual", "mixed"} \/ p = "b"
                               THEN Invalidate(reader[p]) ELSE reader[p]])
    /\ UNCHANGED <<host, desk>>
Changed ==
    /\ Overlap /\ Len(host) = 1
    /\ host' = Append(host, "changed")
    /\ One("b", Invalidate(reader["b"])) /\ UNCHANGED desk
Replace ==
    /\ Family \in {"replace", "mixed"} /\ reader["b"].latest = 1 /\ reader["b"].hold
    /\ One("b", Invalidate(reader["b"])) /\ UNCHANGED <<host, desk>>

\* One card and at most one later frame. Store I/O succeeds. The old service
\* looked up the card by id. The new one queues the row returned by the write.
Card ==
    /\ host = <<>>
    /\ Overlap \/ Family \in {"rejoin", "mixed"} \/ reader["b"].latest = 1
    /\ host' = <<"card">> /\ Write(reader) /\ UNCHANGED desk
Post ==
    /\ Pair \/ Family \in {"small", "mixed"}
    /\ Len(host) = 1 /\ host' = Append(host, "message")
    /\ Write(reader) /\ UNCHANGED desk

\* Each subscription can start rendering on a current grant. On the old
\* shared chain only the current target could begin. Skip removed targets.
CanBegin(p) ==
    /\ Len(host) > 0 /\ reader[p].phase = "new" /\ ~reader[p].hold
    /\ Split \/ p = First \/ reader[First].phase = "done"
Begin(p) ==
    /\ CanBegin(p)
    /\ LET r == reader[p]
           paint == Live(r) /\ r.memo = "yes"
       IN One(p, [r EXCEPT !.phase = IF paint THEN "paint" ELSE "done"])
    /\ UNCHANGED <<host, desk>>
CanFinish(p) == reader[p].phase = "paint"
Finish(p) ==
    /\ CanFinish(p)
    /\ LET r == [reader[p] EXCEPT !.phase = "done"]
           card == IF RepeatCard THEN <<"card", "card">> ELSE <<"card">>
       IN One(p, IF Fixed("lifetime") /\ r.life # 1 THEN r ELSE Send(r, card, <<>>))
    /\ UNCHANGED <<host, desk>>

\* The old room chain broadcasts once all targets return from the card
\* loop. Each subscription now waits only on its own card. Removing FIFO lets
\* the synchronous message overtake an unfinished render in that lane.
CanTail(p) ==
    /\ Len(host) = 2 /\ ~reader[p].tail
    /\ IF Split THEN reader[p].phase = "done" \/ (~Fixed("fifo") /\ CanFinish(p))
       ELSE \A q \in People : reader[q].phase = "done"
TailFrame(p) ==
    /\ CanTail(p) /\ (Split \/ p = First)
    /\ Write([q \in People |-> IF Split /\ p # q THEN reader[q]
               ELSE Send([reader[q] EXCEPT !.tail = TRUE], <<host[2]>>, <<>>)])
    /\ UNCHANGED <<host, desk>>

\* At a drain the producer has yielded and no internal delivery can advance.
\* Do not require an unrelated authority response. Each internal action
\* advances new -> paint -> done or sets tail once; no internal cycle exists.
Runnable == \E p \in People : CanBegin(p) \/ CanFinish(p) \/ CanTail(p)

\* A kind lookup can finish before or after its replacement, even after leave.
\* truth records only the authoritative answer; memo models the implementation.
Answer(r, n, result) ==
    LET s == [r EXCEPT !.pending = @ \ {n}, !.truth = IF n = r.latest THEN result ELSE @]
        grant == result = "yes"
        batch == IF SwapDesk /\ Len(s.dq) = 2 THEN <<s.dq[2], s.dq[1]>> ELSE s.dq
        t == [s EXCEPT !.hold = FALSE, !.memo = result, !.hq = <<>>, !.dq = <<>>,
                       !.life = IF ~grant /\ Live(s) THEN 0 ELSE @]
    IN IF n # r.latest /\ ~AcceptOld THEN s
       ELSE IF grant /\ s.hold THEN Send(t, s.hq, batch) ELSE t
Reply(p, n, result) ==
    /\ n \in reader[p].pending
    /\ CASE Pair -> /\ Len(host) = 2 /\ ~Runnable
                    /\ result = IF p = "a" \/ Allow THEN "yes" ELSE "no"
         [] Family = "small" -> Len(desk) = 2 /\ result = "yes"
         [] Family = "drop" -> ~Live(reader[p])
         [] OTHER -> TRUE
    /\ One(p, Answer(reader[p], n, result)) /\ UNCHANGED <<host, desk>>

\* Ordinary desk broadcasts do not use the host queue. Only the open and
\* close of this one prompt have a specified order relative to each other.
Prompt ==
    /\ Overlap \/ (Family = "small" /\ Len(host) = 2) \/ (Family = "drop" /\ Len(host) = 1)
    /\ Live(reader["b"]) /\ Len(desk) < 2
    /\ LET event == IF Len(desk) = 0 THEN "open" ELSE "close"
       IN /\ desk' = Append(desk, event)
          /\ One("b", Send(reader["b"], <<>>, <<event>>))
    /\ UNCHANGED host

\* unsubscribe and remove cancel existing holds. An in-flight render itself
\* is not a held callback. Only unsubscribe permits reuse of this socket.
Leave(kind) ==
    /\ reader["b"].life = 1
    /\ (Family = "drop" /\ Len(desk) = 2) \/ (Family = "rejoin" /\ CanFinish("b"))
    /\ One("b", [reader["b"] EXCEPT !.life = kind, !.hold = FALSE, !.hq = <<>>, !.dq = <<>>])
    /\ UNCHANGED <<host, desk>>
Rejoin ==
    /\ Family = "rejoin" /\ reader["b"].life = 0 /\ reader["b"].memo = "yes"
    /\ One("b", [reader["b"] EXCEPT !.life = 2]) /\ UNCHANGED <<host, desk>>

Next == \/ Refresh \/ Changed \/ Replace \/ Card \/ Post \/ Prompt \/ Rejoin
        \/ \E kind \in {0, 3} : Leave(kind)
        \/ \E p \in People : Begin(p) \/ Finish(p) \/ TailFrame(p)
        \/ \E p \in People, n \in {1, 2}, result \in {"yes", "no"} : Reply(p, n, result)

Prefix(xs, ys) == Len(xs) <= Len(ys) /\ xs = SubSeq(ys, 1, Len(xs))
Owed(p) == reader[p].life = 1 /\ reader[p].truth = "yes"
VetoNow == \A p \in People : reader[p].truth = "wait" => reader[p].memo # "yes"
LatestWins == \A p \in People :
    LET r == reader[p] IN
    /\ r.truth # "wait" => r.memo = r.truth
    /\ Family # "drop" /\ Family # "rejoin" => (Live(r) = (r.truth # "no"))
GrantedAtSend == \A p \in People : emitted[p] # Empty => Live(reader[p]) /\ reader[p].truth = "yes"
NoRevival == \A p \in People : emitted[p] # Empty => reader[p].life = 1
HostOrder == \A p \in People : Prefix(reader[p].h, host)
DeskOrder == \A p \in People : Prefix(reader[p].d, desk)
HostDrained == (~Runnable /\ (~Pair \/ Len(host) = 2)) =>
               \A p \in People : Owed(p) => reader[p].h = host
DeskDrained == \A p \in People : Owed(p) => reader[p].d = desk

\* Negated reachability controls, not product rules. TLC must refute each.
NoIndependentDrain == ~(reader["b"].hold /\ Len(reader["a"].h) = 2)
NoReverseDrain == ~(reader["a"].hold /\ Len(reader["b"].h) = 2)
NoBothDone == ~(Len(reader["a"].h) = 2 /\ Len(reader["b"].h) = 2)
NoDeniedPeer == ~(Len(reader["a"].h) = 2 /\ reader["b"].truth = "no")
NoNewerFirst == LET b == reader["b"] IN
    ~(b.latest = 2 /\ b.pending = {1} /\ Len(emitted["b"].h) = 2 /\ Len(emitted["b"].d) = 2)
NoOlderFirst == LET b == reader["b"] IN
    ~(b.pending = {2} /\ b.hold /\ Len(b.hq) = 2 /\ Len(b.dq) = 2)
NoRejoinDuringRender == ~(reader["b"].life = 2 /\ CanFinish("b"))
NoDisconnect == ~(reader["b"].life = 3 /\ reader["b"].truth = "yes" /\ reader["b"].phase = "done")
=============================================================================
