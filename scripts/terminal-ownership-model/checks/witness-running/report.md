# Waiting

TLC reached 18 states and 17 steps. The chart draws 18 states and 17 arrows.

## NoRejectedStop breaks
The shortest path has 5 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Start tool: Tool started / dispatched / pinned
4. Roll back Stop: Tool started / dispatched / pinned / Stop rejected
5. Save result: Tool settled / succeeded / pinned / Stop rejected

## NoSettlement breaks
The shortest path has 8 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Start tool: Tool started / dispatched / pinned
4. Commit Stop: Tool started / stopping / pinned / reply pending
5. Deliver abort: Tool started / stopping / pinned / abort sent
6. Return to caller: Tool started / stopping / pinned / signalled / answered
7. Save result: Tool settled / stopped / pinned / signalled / answered
8. Release execution pin: Tool settled / stopped / free / signalled / answered

## Rules that hold
Independent, SignalFirst, PinUntilAbort, NoEarlyReceipt, TerminalReceipt, NoLateEffect, KeepRunning, NoRejectedPin, NoSpeculation
