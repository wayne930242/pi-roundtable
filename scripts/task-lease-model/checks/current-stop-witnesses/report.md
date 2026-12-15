# TaskLease

TLC reached 877 states, more than the chart budget of 500, so the chart draws only the bug paths: 24 states and 29 arrows.

## CancelPending breaks
The shortest path has 3 steps:
0. Input available
1. record the input: Request saved
2. press Stop: Stop requested
3. Stop returns false: Request saved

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
3. recheck the request: Checking assignment
4. archive the agent: Agent archived
5. restore the same agent: Restored without lease - checking assignment
6. dispatch run: Revoked turn dispatched

## MissThenRun breaks
The shortest path has 6 steps:
0. Input available
1. record the input: Request saved
2. press Stop: Stop requested
3. Stop returns false: Request saved
4. publish the run: Card working
5. recheck the request: Checking assignment
6. dispatch run: Turn dispatched

## StopBound breaks
The shortest path has 7 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. recheck the request: Checking assignment
4. dispatch run: Turn dispatched
5. begin execution: Runtime registered
6. press Stop without a target id: Stop without an identified turn
7. runtime accepts Stop: Runtime accepts Stop without a target id

## HelperBound breaks
The shortest path has 8 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. recheck the request: Checking assignment
4. dispatch run: Turn dispatched
5. begin execution: Runtime registered
6. start a helper for this turn: Helper running
7. press Stop without a target id: Helper running
8. runtime accepts Stop: Parent and helper accept Stop without a target id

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
13. new runtime accepts earlier Stop: Fresh turn accepts earlier Stop

## HelperRace breaks
The shortest path has 15 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. press Stop: Stop requested
4. begin the Stop lookup: Checking Stop
5. archive the agent: Agent archived
6. reject the request: Agent archived
7. reject the stale result: Agent archived
8. restore the same agent: Stopped
9. send fresh input: Request saved - earlier Stop pending
10. publish the run: Card working - earlier Stop pending
11. recheck the request: Checking assignment - earlier Stop pending
12. dispatch run: Turn dispatched - earlier Stop pending
13. begin execution: Runtime registered - earlier Stop pending
14. start a helper for this turn: Fresh helper running
15. new runtime accepts earlier Stop: Fresh parent and helper accept earlier Stop

## Rules that hold
LiveRevision, KeepApproval, HeldDisposition, NoFalseVeto, HonestStop, AckNotExit, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
