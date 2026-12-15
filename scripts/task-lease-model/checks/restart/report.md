# TaskLease

TLC reached 70 states and 101 steps. The chart draws 22 states and 47 arrows.
The chart does not draw 5 steps that stay in one chart state.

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
DispatchCurrent, LiveRevision, KeepApproval, NoFalseVeto, HonestStop, StoppedNoReply, ReplyAndFilesCurrent, ProtectReplacement, NoReplay, PreserveSettled, NoUnsafeRecovery
