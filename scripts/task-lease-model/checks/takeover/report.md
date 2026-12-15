# TaskLease

TLC reached 23 states and 27 steps. The chart draws 13 states and 16 arrows.
The chart does not draw 3 steps that stay in one chart state.

## DispatchCurrent breaks
The shortest path has 5 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. recheck the request: Checking assignment
4. another run takes over: Replacement working - checking assignment
5. dispatch run: Revoked turn dispatched

## Rules that hold
LiveRevision, KeepApproval, HoldUntilApproved, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
