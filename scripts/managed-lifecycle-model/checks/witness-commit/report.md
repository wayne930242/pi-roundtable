# Lifecycle

TLC reached 1,572 states, more than the chart budget of 500, so the chart draws only the bug paths: 6 states and 10 arrows.

## NoQueueLoss breaks
The shortest path has 4 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Restart: Approved and queued
3. Reconcile on read: Retired
4. Press again: Retired

## NoLostAnswer breaks
The shortest path has 4 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Lose decision reply: Approved and queued
3. Reconcile on read: Retired
4. Press again: Retired

## NoRollback breaks
The shortest path has 5 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Claim rolls back: Approved and queued
5. Release lease: Retired

## NoUncertain breaks
The shortest path has 6 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Lose claim reply: Claim committed
5. Release lease: Claim committed
6. Reconcile on read: Unknown result

## NoOrphan breaks
The shortest path has 9 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Receive ticket: Approved and queued
3. Burn ticket: Approved and queued
4. Commit claim: Claim committed
5. Recheck before effect: Claim committed
6. Call tool: Effect started
7. Restart: Claim committed
8. Reconcile on read: Unknown result
9. Press again: Unknown result

## Rules that hold
NoForeignTarget, NoForeignAck, OwnerReachable, SignalDelivered, NoStartAfterAck, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
