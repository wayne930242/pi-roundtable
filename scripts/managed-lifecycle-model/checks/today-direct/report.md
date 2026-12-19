# Capacity

TLC reached 5 states and 4 steps. The chart draws 5 states and 4 arrows.

## NoPoolStall breaks
The shortest path has 4 steps:
0. 1 ready
1. Reserve a connection: 1 reserved
2. Start transaction: 1 row wait
3. Lock operation: 1 checking
4. Look up session: 1 needs DB

## Rules that hold
LivePin
