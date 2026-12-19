# Lifecycle

TLC reached 115 states and 161 steps. The chart draws 14 states and 19 arrows.
The chart does not draw 98 steps that stay in one chart state.

## NoForeignTarget breaks
The shortest path has 7 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Call tool: Effect started
7. Read target: Effect started / peer offers Stop

## NoForeignAck breaks
The shortest path has 8 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Call tool: Effect started
7. Request Stop: Stop recorded
8. Return Stop receipt: No signal

## SignalDelivered breaks
The shortest path has 8 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Call tool: Effect started
7. Request Stop: Stop recorded
8. Return Stop receipt: No signal

## Rules that hold
OwnerReachable, NoStartAfterAck, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
