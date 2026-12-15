# TaskLease

TLC reached 2,346 states, more than the chart budget of 500, so the chart draws only the bug paths: 6 states and 5 arrows.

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
