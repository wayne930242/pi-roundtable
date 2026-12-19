# Capacity

TLC reached 96 states and 108 steps. The chart draws 48 states and 53 arrows.
The chart does not draw 3 steps that stay in one chart state.

## NoDelayedQuery breaks
The shortest path has 3 steps:
0. 1 ready / 2 ready / pinned
1. Start transaction: 1 row wait / 2 ready / pinned
2. Lock operation: 1 checking / 2 ready / pinned
3. Look up session: 1 needs DB / 2 ready / pinned

## NoBusyRead breaks
The shortest path has 13 steps:
0. 1 ready / 2 ready / pinned
1. Start transaction: 1 row wait / 2 ready / pinned
2. Lock operation: 1 checking / 2 ready / pinned
3. Look up session: 1 needs DB / 2 ready / pinned
4. Borrow connection: 1 loading / 2 ready / pinned
5. Release nested connection: 1 loaded / 2 ready / pinned
6. Commit and release: 1 done / 2 ready / pinned
7. Start transaction: 1 done / 2 row wait / pinned
8. Lock operation: 1 done / 2 checking / pinned
9. Look up session: 1 done / 2 needs DB / pinned
10. Borrow connection: 1 done / 2 loading / pinned
11. Release nested connection: 1 done / 2 loaded / pinned
12. Commit and release: 1 done / 2 done / pinned
13. Check live lock: 1 done / 2 done / pinned

## NoDrain breaks
The shortest path has 13 steps:
0. 1 ready / 2 ready / pinned
1. Start transaction: 1 row wait / 2 ready / pinned
2. Lock operation: 1 checking / 2 ready / pinned
3. Look up session: 1 needs DB / 2 ready / pinned
4. Borrow connection: 1 loading / 2 ready / pinned
5. Release nested connection: 1 loaded / 2 ready / pinned
6. Commit and release: 1 done / 2 ready / pinned
7. Start transaction: 1 done / 2 row wait / pinned
8. Lock operation: 1 done / 2 checking / pinned
9. Look up session: 1 done / 2 needs DB / pinned
10. Borrow connection: 1 done / 2 loading / pinned
11. Release nested connection: 1 done / 2 loaded / pinned
12. Commit and release: 1 done / 2 done / pinned
13. Complete queued work: 1 done / 2 done

## Rules that hold
NoPoolStall, LivePin
