# Handoff

TLC reached 8 states and 7 steps. The chart draws 8 states and 7 arrows.

## NoPendingSibling breaks
The shortest path has 4 steps:
0. Origin holds prompts / closes 0 and 0
1. Withdraw second prompt: Origin holds prompts / sibling withdrawn / closes 0 and 0
2. Commit live prompts: Publication committed / sibling withdrawn / closes 0 and 0
3. Discard while awaiting reply: Discarded before reply / discard / sibling withdrawn / closes 1 and 1
4. Handle publication reply: Unbound rows withdrawn / discard / sibling withdrawn / closes 1 and 1

## Rules that hold
Exclusive, OneClose, NoClosedOffer, NoClosedEffect, PublishedOnce, NoFailedGrant, LiveSibling, AllReleased
