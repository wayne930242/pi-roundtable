# Lifecycle

TLC reached 89 states and 122 steps. The chart draws 14 states and 15 arrows.
The chart does not draw 90 steps that stay in one chart state.

## NoForeignTarget breaks
The shortest path has 3 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Read target: Approved and queued / peer offers Stop

## NoForeignAck breaks
The shortest path has 4 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Request Stop: Stopped before start
4. Return Stop receipt: Stopped before start

## Rules that hold
OwnerReachable, SignalDelivered, NoStartAfterAck, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
