# Lifecycle

TLC reached 170 states and 227 steps. The chart draws 19 states and 24 arrows.
The chart does not draw 137 steps that stay in one chart state.

## NoForeignTarget breaks
The shortest path has 6 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Read target: Claim committed / peer offers Stop

## NoForeignAck breaks
The shortest path has 7 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Request Stop: Stop recorded
7. Return Stop receipt: No signal

## SignalDelivered breaks
The shortest path has 7 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Request Stop: Stop recorded
7. Return Stop receipt: No signal

## NoStartAfterAck breaks
The shortest path has 8 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Request Stop: Stop recorded
7. Return Stop receipt: No signal
8. Call tool: No signal / late start

## Rules that hold
OwnerReachable, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
