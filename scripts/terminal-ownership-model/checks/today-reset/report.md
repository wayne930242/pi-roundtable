# Waiting

TLC reached 10 states and 11 steps. The chart draws 10 states and 11 arrows.

## Independent breaks
The shortest path has 5 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Mark stale: In the queue / stale / pinned / reply pending
4. Deliver abort: In the queue / stale / pinned / abort sent
5. Return to caller: In the queue / stale / pinned / signalled / answered

## Rules that hold
SignalFirst, PinUntilAbort, NoEarlyReceipt, TerminalReceipt, NoLateEffect, KeepRunning, NoRejectedPin, NoSpeculation
