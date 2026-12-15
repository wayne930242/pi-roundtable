# TaskLease

TLC reached 21,559 states, more than the chart budget of 500, so the chart draws only the bug paths: 17 states and 18 arrows.

## CancelPending breaks
The shortest path has 3 steps:
0. Input available
1. record the input: Request saved
2. press Stop: Stop requested
3. Stop returns false: Request saved

## DispatchCurrent breaks
The shortest path has 5 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. recheck the request: Checking assignment
4. another run takes over: Replacement working - checking assignment
5. dispatch run: Revoked turn dispatched

## NoStrandedCard breaks
The shortest path has 6 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. lose the process: Host lost
4. restart and load the card: Observer sees a working card
5. check ownership evidence: Runner confirmed dead
6. refresh the original link: Only Stop remains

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

## Rules that hold
LiveRevision, KeepApproval, HeldDisposition, NoFalseVeto, HonestStop, AckNotExit, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, EditInPlace
