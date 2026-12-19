# Lifecycle

TLC reached 23 states and 23 steps. The chart draws 10 states and 11 arrows.
The chart does not draw 6 steps that stay in one chart state.

## NoForeignSuccess breaks
The shortest path has 9 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Call tool: Effect started
7. Cannot reach owner: Effect started / no route
8. Tool returns: Result ready / no route
9. Save result: Succeeded / no route

## Rules that hold
NoForeignTarget, NoForeignAck, OwnerReachable, SignalDelivered, NoStartAfterAck, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
