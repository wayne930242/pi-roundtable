# Capacity

TLC reached 33 states and 48 steps. The chart draws 33 states and 48 arrows.

## NoPoolStall breaks
The shortest path has 5 steps:
0. 1 ready / 2 ready
1. Start transaction: 1 row wait / 2 ready
2. Start transaction: 1 row wait / 2 row wait
3. Lock operation: 1 checking / 2 row wait
4. Look up session: 1 needs DB / 2 row wait
5. Lock operation: 1 needs DB / 2 checking

## Rules that hold
LivePin
