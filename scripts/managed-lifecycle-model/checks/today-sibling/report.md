# Capacity

TLC reached 76 states and 91 steps. The chart draws 38 states and 45 arrows.
The chart does not draw 1 steps that stay in one chart state.

## NoPoolStall breaks
The shortest path has 3 steps:
0. 1 ready / 2 ready / pinned
1. Start transaction: 1 row wait / 2 ready / pinned
2. Lock operation: 1 checking / 2 ready / pinned
3. Look up session: 1 needs DB / 2 ready / pinned

## Rules that hold
LivePin
