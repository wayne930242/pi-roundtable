# Decline

TLC reached 14 states and 13 steps. The chart draws 14 states and 13 arrows.

## ConfirmedCallback breaks
The shortest path has 3 steps:
0. Awaiting decision
1. Commit decline: declined / reply pending / callbacks 0
2. Repeat decline before reply: declined / reply pending / early retry / close sent withdrawal / callbacks 0
3. Receive commit reply: declined / confirmed / early retry / close sent withdrawal / callbacks 0

## Rules that hold
WriterOnly, AtMostOne, SingleRelease, SameReceipt
