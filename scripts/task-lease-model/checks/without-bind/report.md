# TaskLease

TLC reached 22,540 states, more than the chart budget of 500, so the chart draws only the bug paths: 10 states and 10 arrows.

## StopBound breaks
The shortest path has 3 steps:
0. Input available
1. record the input: Request saved
2. press Stop without a target id: Stop without an identified turn
3. cancel before dispatch: Request cancelled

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
DispatchCurrent, LiveRevision, KeepApproval, HeldDisposition, NoFalseVeto, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
