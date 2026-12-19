# Lifecycle

TLC reached 272 states and 404 steps. The chart draws 15 states and 26 arrows.
The chart does not draw 282 steps that stay in one chart state.

## NoLiveLoss breaks
The shortest path has 8 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Lose only the lease: Claim committed
6. Recheck before effect: Claim committed
7. Call tool: Effect started
8. Reconcile on read: Unknown result

## Rules that hold
NoForeignTarget, NoForeignAck, OwnerReachable, SignalDelivered, NoStartAfterAck, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
