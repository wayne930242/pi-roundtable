# Waiting

TLC reached 58 states and 86 steps. The chart draws 58 states and 86 arrows.

## Independent breaks
The shortest path has 5 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Commit Stop: In the queue / stopped / pinned / reply pending
4. Deliver abort: In the queue / stopped / pinned / abort sent
5. Return to caller: In the queue / stopped / pinned / signalled / answered

## TerminalReceipt breaks
The shortest path has 6 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Commit Stop: In the queue / stopped / pinned / reply pending
4. Deliver abort: In the queue / stopped / pinned / abort sent
5. Return to caller: In the queue / stopped / pinned / signalled / answered
6. Peer retries after cleanup: In the queue / stopped / pinned / signalled / answered / no terminal receipt

## Rules that hold
SignalFirst, PinUntilAbort, NoEarlyReceipt, NoLateEffect, KeepRunning, NoRejectedPin, NoSpeculation
