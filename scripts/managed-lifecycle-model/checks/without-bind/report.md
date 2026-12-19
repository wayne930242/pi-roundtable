# Lifecycle

TLC reached 605 states, more than the chart budget of 500, so the chart draws only the bug paths: 3 states and 2 arrows.

## OwnerReachable breaks
The shortest path has 2 steps:
0. Awaiting decision
1. Approve: Approved and queued
2. Cannot reach owner: Approved and queued / no route

## Rules that hold
NoForeignTarget, NoForeignAck, SignalDelivered, NoStartAfterAck, OneCall, KnownCommit, NoReconstruction, SameDecision, RecoveryResult, ReportTruth, NoStranded
