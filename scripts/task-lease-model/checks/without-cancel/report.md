# TaskLease

TLC reached 26,069 states, more than the chart budget of 500, so the chart draws only the bug paths: 3 states and 3 arrows.

## CancelPending breaks
The shortest path has 3 steps:
0. Input available
1. record the input: Request saved
2. press Stop: Stop requested
3. Stop returns false: Request saved

## Rules that hold
DispatchCurrent, LiveRevision, KeepApproval, HoldUntilApproved, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
