# Lifecycle

TLC reached 100 states and 126 steps. The chart draws 13 states and 23 arrows.
The chart does not draw 69 steps that stay in one chart state.

## NoEarlyStop breaks
The shortest path has 3 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Request Stop: Stopped before start
3. Send abort: Stopped before start

## NoFencedStop breaks
The shortest path has 7 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Request Stop: Stop recorded
6. Send abort: Abort sent
7. Recheck before effect: Abort sent

## NoLateSuccess breaks
The shortest path has 10 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Call tool: Effect started
7. Tool returns: Result ready
8. Request Stop: Stop recorded
9. Save earlier success: Succeeded
10. Send abort: Succeeded

## NoPersistingEffect breaks
The shortest path has 10 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Call tool: Effect started
7. Request Stop: Stop recorded
8. Send abort: Abort sent
9. Tool returns: Abort sent
10. Cannot undo effect: Stopped after start

## Rules that hold
NoForeignTarget, NoForeignAck, OwnerReachable, SignalDelivered, NoStartAfterAck, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
