# TaskLease

TLC reached 15 states and 18 steps. The chart draws 12 states and 13 arrows.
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
LiveRevision, KeepApproval, NoFalseVeto, HonestStop, StoppedNoReply, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard
