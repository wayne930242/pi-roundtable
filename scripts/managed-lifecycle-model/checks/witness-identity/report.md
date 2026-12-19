# Identity

TLC reached 349 states and 976 steps. The chart draws 24 states and 41 arrows.
The chart does not draw 300 steps that stay in one chart state.

## NoDecisionOnly breaks
The shortest path has 1 step:
0. Original open
1. Decision-only reader approves: Original queued

## NoRefreshed breaks
The shortest path has 3 steps:
0. Original open
1. Look up Stop target: Original open / Stop waiting on 1
2. Approve this card: Original queued / Stop waiting on 1
3. Request Stop: Original stopped

## NoRevocation breaks
The shortest path has 4 steps:
0. Original open
1. Approve this card: Original queued
2. Look up Stop target: Original queued / Stop waiting on 1
3. Refuse after access changed: Original queued
4. Start tool: Original running

## NoStopOnly breaks
The shortest path has 4 steps:
0. Original open
1. Approve this card: Original queued
2. Look up Stop target: Original queued / Stop waiting on 1
3. Start tool: Original running / Stop waiting on 1
4. Stop-only reader stops request 1: Original aborted

## NoStalePress breaks
The shortest path has 6 steps:
0. Original open
1. Look up Stop target: Original open / Stop waiting on 1
2. Another Stop wins: Original cancelled / Stop waiting on 1
3. Issue new card: New open / Stop waiting on 1
4. Approve this card: New queued / Stop waiting on 1
5. Start tool: New running / Stop waiting on 1
6. Return original Stop receipt: New running / original receipt

## Rules that hold
DecisionRights, StopRights, ExactStop, ExactAnswer, LockedRequest, FreshGrant, FreshIdentity, OriginalExpiry, UndispatchedOnly
