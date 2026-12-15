# TaskLease

TLC reached 63 states and 75 steps. The chart draws 19 states and 33 arrows.

## NoStrandedCard breaks
The shortest path has 6 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. lose the process: Host lost
4. restart and load the card: Observer sees a working card
5. check ownership evidence: Runner confirmed dead
6. refresh the original link: Only Stop remains

## StrandedAfterMiss breaks
The shortest path has 8 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. lose the process: Host lost
4. restart and load the card: Observer sees a working card
5. press Stop without a target id: Stop requested by observer
6. Stop returns false: No local runtime to stop
7. check ownership evidence: Runner confirmed dead
8. refresh the original link: Only Stop remains

## Rules that hold
DispatchCurrent, LiveRevision, KeepApproval, HoldUntilApproved, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, EditInPlace
