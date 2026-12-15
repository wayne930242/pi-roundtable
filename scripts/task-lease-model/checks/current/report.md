# TaskLease

TLC reached 2,322 states, more than the chart budget of 500, so the chart draws only the bug paths: 12 states and 11 arrows.

## DispatchCurrent breaks
The shortest path has 5 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. recheck the request: Checking assignment
4. another run takes over: Replacement working - checking assignment
5. dispatch run: Revoked turn dispatched

## NoStrandedCard breaks
The shortest path has 8 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. lose the process: Host lost
4. restart and load the card: Restarted with a working card
5. press Stop: Stop requested after restart
6. Stop returns false: No local runtime to stop
7. check ownership evidence: Runner confirmed dead
8. refresh the original link: Only Stop remains

## Rules that hold
LiveRevision, KeepApproval, NoFalseVeto, HonestStop, StoppedNoReply, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, NoReplay, PreserveSettled, NoUnsafeRecovery
