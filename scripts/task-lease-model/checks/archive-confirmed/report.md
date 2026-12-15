# TaskLease

TLC reached 65 states and 78 steps. The chart draws 17 states and 31 arrows.
The chart does not draw 9 steps that stay in one chart state.

## DispatchCurrent breaks
The shortest path has 6 steps:
0. Approval received
1. record the input: Request saved
2. publish the run: Card working
3. archive the agent: Agent archived
4. restore the same agent: Restored without lease - before lookup
5. recheck the request: Restored without lease - checking assignment
6. dispatch confirmed: Revoked approval spent

## HoldUntilApproved breaks
The shortest path has 6 steps:
0. Approval received
1. record the input: Request saved
2. publish the run: Card working
3. archive the agent: Agent archived
4. restore the same agent: Restored without lease - before lookup
5. recheck the request: Restored without lease - checking assignment
6. dispatch confirmed: Revoked approval spent

## Rules that hold
LiveRevision, KeepApproval, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
