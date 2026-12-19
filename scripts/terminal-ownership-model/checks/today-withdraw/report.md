# Waiting

TLC reached 7 states and 6 steps. The chart draws 7 states and 6 arrows.

## Independent breaks
The shortest path has 4 steps:
0. Approval pending / pinned
1. Approve: Approved before attachment / queued / pinned
2. Hand off to queue: In the queue / queued / pinned
3. Abort the queue signal: In the queue / queued / pinned / signalled
4. Mark withdrawn: In the queue / withdrawn / pinned / signalled

## Rules that hold
SignalFirst, PinUntilAbort, NoEarlyReceipt, TerminalReceipt, NoLateEffect, KeepRunning, NoRejectedPin, NoSpeculation
