# Waiting

TLC reached 66 states and 110 steps. The chart draws 66 states and 110 arrows.

## NoEarlyStop breaks
The shortest path has 4 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Commit Stop: Approved before attachment / stopped / pinned / reply pending
3. Deliver abort: Approved before attachment / stopped / pinned / abort sent
4. Return to caller: Approved before attachment / stopped / pinned / signalled / answered

## NoOverlap breaks
The shortest path has 5 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Commit Stop: In the queue / stopped / pinned / reply pending
4. Peer retries before signal: In the queue / stopped / pinned / reply pending / peer refused
5. Owner retries Stop: In the queue / stopped / pinned / signalled / reply pending / owner retry / peer refused

## NoLateCallback breaks
The shortest path has 8 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Commit Stop: In the queue / stopped / pinned / reply pending
4. Deliver abort: In the queue / stopped / pinned / abort sent
5. Return to caller: In the queue / stopped / pinned / signalled / answered
6. Release waiting pin: Retired / stopped / free / signalled / answered
7. Peer retries after cleanup: Retired / stopped / free / signalled / answered / peer has receipt
8. Let queue resume: Retired / stopped / free / signalled / answered / peer has receipt / queue resumed after receipt

## Rules that hold
Independent, SignalFirst, PinUntilAbort, NoEarlyReceipt, TerminalReceipt, NoLateEffect, KeepRunning, NoRejectedPin, NoSpeculation
