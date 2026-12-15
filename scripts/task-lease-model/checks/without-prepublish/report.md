# TaskLease

TLC reached 27,037 states, more than the chart budget of 500, so the chart draws only the bug paths: 5 states and 5 arrows.

## DispatchCurrent breaks
The shortest path has 5 steps:
0. Input available
1. record the input: Request saved
2. another run takes over: Request saved
3. publish the run: Card working
4. recheck the request: Checking assignment
5. dispatch run: Revoked turn dispatched

## Rules that hold
LiveRevision, KeepApproval, HoldUntilApproved, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
