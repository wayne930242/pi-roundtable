# TaskLease

TLC reached 769 states, more than the chart budget of 500, so the chart draws only the bug paths: 14 states and 14 arrows.

## RestartMiss breaks
The shortest path has 14 steps:
0. Input available
1. record the input: Request saved
2. publish the run: Card working
3. press Stop: Stop requested
4. lose the process: Host lost
5. restart and load the card: Earlier Stop in transit
6. check ownership evidence: Runner confirmed dead
7. edit the card in place: Stopped
8. send fresh input: Request saved - earlier Stop pending
9. publish the run: Card working - earlier Stop pending
10. recheck the request: Checking assignment - earlier Stop pending
11. dispatch run: Turn dispatched - earlier Stop pending
12. begin execution: Runtime registered - earlier Stop pending
13. start a helper for this turn: Fresh helper running
14. Stop returns false: Fresh helper running

## Rules that hold
DispatchCurrent, LiveRevision, KeepApproval, HeldDisposition, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
