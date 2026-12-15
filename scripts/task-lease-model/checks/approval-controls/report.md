# TaskLease

TLC reached 1,377 states, more than the chart budget of 500, so the chart draws only the bug paths: 15 states and 18 arrows.

## ApprovalCancelled breaks
The shortest path has 4 steps:
0. Approval received
1. record the input: Request saved
2. press Stop: Stop requested
3. cancel before dispatch: Request cancelled
4. keep the saved input without publishing: Waiting for approval

## ApproveOnce breaks
The shortest path has 4 steps:
0. Approval received
1. record the input: Request saved
2. publish the run: Card working
3. recheck the request: Checking assignment
4. dispatch confirmed: Turn dispatched

## ApprovalVetoed breaks
The shortest path has 6 steps:
0. Approval received
1. record the input: Request saved
2. publish the run: Card working
3. recheck the request: Checking assignment
4. archive the agent: Agent archived
5. restore the same agent: Restored without lease - checking assignment
6. reject the request: Dispatch refused

## ApproveAgain breaks
The shortest path has 8 steps:
0. Approval received
1. record the input: Request saved
2. press Stop: Stop requested
3. cancel before dispatch: Request cancelled
4. keep the saved input without publishing: Waiting for approval
5. approve again: Request saved
6. publish the run: Card working
7. recheck the request: Checking assignment
8. dispatch confirmed: Turn dispatched

## NoImplicitApproval breaks
The shortest path has 8 steps:
0. Approval received
1. record the input: Request saved
2. press Stop: Stop requested
3. cancel before dispatch: Request cancelled
4. keep the saved input without publishing: Waiting for approval
5. decline the held action: Request saved
6. publish the run: Card working
7. recheck the request: Checking assignment
8. dispatch without releasing the held action: Turn dispatched

## RefusalDismissed breaks
The shortest path has 13 steps:
0. Approval received
1. record the input: Request saved
2. publish the run: Card working
3. archive the agent: Agent archived
4. reject the request: Agent archived
5. reject the stale result: Agent archived
6. restore the same agent: Stopped
7. decline the held action: Request saved
8. publish the run: Card working
9. recheck the request: Checking assignment
10. dispatch without releasing the held action: Turn dispatched
11. begin execution: Runtime registered
12. runtime returns: Reply ready
13. settle the turn: Reply and files saved

## Rules that hold
DispatchCurrent, LiveRevision, KeepApproval, HeldDisposition, NoFalseVeto, StopBound, HelperBound, HonestStop, AckNotExit, CancelPending, NoCancelledRun, StoppedNoReply, KeepInput, ReplyAndFilesCurrent, SettlementFenced, ProtectReplacement, ProgressFenced, NoReplay, PreserveSettled, NoUnsafeRecovery, NoStrandedCard, EditInPlace
