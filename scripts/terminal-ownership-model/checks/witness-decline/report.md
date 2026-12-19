# Decline

TLC reached 14 states and 13 steps. The chart draws 14 states and 13 arrows.

## NoRollback breaks
The shortest path has 1 step:
0. Awaiting decision
1. Roll back decline: Decline rolled back

## NoObserverFirst breaks
The shortest path has 2 steps:
0. Awaiting decision
1. Commit decline: declined / reply pending / callbacks 0
2. Read receipt: declined / reply pending / early read / close sent withdrawal / callbacks 0

## NoSilentStop breaks
The shortest path has 3 steps:
0. Awaiting decision
1. Commit cancellation: cancelled / reply pending / callbacks 0
2. Receive commit reply: cancelled / confirmed / close sent withdrawal / callbacks 0
3. Repeat decision: cancelled / confirmed / close sent withdrawal / repeated / callbacks 0

## NoConfirmedRepeat breaks
The shortest path has 4 steps:
0. Awaiting decision
1. Commit decline: declined / reply pending / callbacks 0
2. Read receipt: declined / reply pending / early read / close sent withdrawal / callbacks 0
3. Receive commit reply: declined / confirmed / early read / close sent withdrawal / callbacks 1
4. Repeat decision: declined / confirmed / early read / close sent withdrawal / repeated / callbacks 1

## Rules that hold
ConfirmedCallback, WriterOnly, AtMostOne, SingleRelease, SameReceipt
