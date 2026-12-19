# Handoff

TLC reached 22 states and 25 steps. The chart draws 22 states and 25 arrows.

## NoRejectedBatch breaks
The shortest path has 1 step:
0. Origin holds prompts / closes 0 and 0
1. Reject publication at commit: Publication rolled back / closes 1 and 1

## NoOverlapDiscard breaks
The shortest path has 3 steps:
0. Origin holds prompts / closes 0 and 0
1. Commit live prompts: Publication committed / closes 0 and 0
2. Bind native prompt: Published and refreshing / closes 0 and 0
3. Discard origin: Published and refreshing / discard / closes 0 and 0

## NoSibling breaks
The shortest path has 7 steps:
0. Origin holds prompts / closes 0 and 0
1. Withdraw second prompt: Origin holds prompts / sibling withdrawn / closes 0 and 0
2. Commit live prompts: Publication committed / sibling withdrawn / closes 0 and 0
3. Bind native prompt: Published and refreshing / sibling withdrawn / closes 0 and 1
4. Discard origin: Published and refreshing / discard / sibling withdrawn / closes 0 and 1
5. Return from publication: Refresh complete / discard / sibling withdrawn / closes 0 and 1
6. List cards: Card listed / discard / sibling withdrawn / closes 0 and 1
7. Approve the listed card: Tool ran / discard / sibling withdrawn / closes 1 and 1

## Rules that hold
Exclusive, OneClose, NoClosedOffer, NoClosedEffect, PublishedOnce, NoFailedGrant, LiveSibling, AllReleased
