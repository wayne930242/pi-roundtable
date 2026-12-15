# TaskLease

TLC reached 21,493 states, more than the chart budget of 500, so the chart draws only the bug paths: 7 states and 6 arrows.

## NoStrandedCard breaks
The shortest path has 6 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. lose the process: Host lost
4. restart and load the card: Observer sees a working card
5. check ownership evidence: Runner confirmed dead
6. refresh the original link: Only Stop remains

## Rules that hold
DispatchCurrent, LiveRevision, KeepApproval, HoldUntilApproved, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, EditInPlace
