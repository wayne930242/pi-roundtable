# TaskLease

TLC reached 226 states and 359 steps. The chart draws 25 states and 71 arrows.
The chart does not draw 72 steps that stay in one chart state.

## EarlyStop breaks
The shortest path has 3 steps:
0. Input available
1. record the input: Request saved
2. press Stop: Stop requested
3. Stop returns false: Request saved

## DispatchCurrent breaks
The shortest path has 6 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. archive the agent: Agent archived
4. restore the same agent: Restored without lease - before lookup
5. recheck the request: Restored without lease - checking assignment
6. dispatch run: Revoked turn dispatched

## DelayedStop breaks
The shortest path has 13 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. press Stop: Stop requested
4. archive the agent: Agent archived
5. reject the request: Agent archived
6. reject the stale result: Agent archived
7. restore the same agent: Stopped
8. send fresh input: Request saved - earlier Stop pending
9. publish the run: Card working - earlier Stop pending
10. recheck the request: Checking assignment - earlier Stop pending
11. dispatch run: Turn dispatched - earlier Stop pending
12. begin execution: Runtime registered - earlier Stop pending
13. new runtime accepts earlier Stop: Fresh runtime acknowledges Stop

## Rules that hold
LiveRevision, KeepApproval, NoFalseVeto, HonestStop, StoppedNoReply, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard
