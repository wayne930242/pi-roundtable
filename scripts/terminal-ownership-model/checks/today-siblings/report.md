# Handoff

TLC reached 32 states and 33 steps. The chart draws 32 states and 33 arrows.

## Exclusive breaks
The shortest path has 2 steps:
0. Origin holds prompts / closes 0 and 0
1. Commit live prompts: Publication committed / closes 0 and 0
2. Bind native prompt: Published and refreshing / two owners / closes 0 and 0

## OneClose breaks
The shortest path has 4 steps:
0. Origin holds prompts / closes 0 and 0
1. Withdraw second prompt: Origin holds prompts / sibling withdrawn / closes 0 and 0
2. Commit live prompts: Publication committed / sibling withdrawn / closes 0 and 0
3. Bind native prompt: Published and refreshing / two owners / sibling withdrawn / closes 0 and 1
4. Discard origin: Published and refreshing / discard / sibling withdrawn / closes 1 and 2

## NoClosedOffer breaks
The shortest path has 5 steps:
0. Origin holds prompts / closes 0 and 0
1. Commit live prompts: Publication committed / closes 0 and 0
2. Bind native prompt: Published and refreshing / two owners / closes 0 and 0
3. Discard origin: Published and refreshing / discard / closes 1 and 1
4. Return from publication: Refresh complete / discard / closes 1 and 1
5. List cards: Card listed / discard / closes 1 and 1

## NoClosedEffect breaks
The shortest path has 6 steps:
0. Origin holds prompts / closes 0 and 0
1. Commit live prompts: Publication committed / closes 0 and 0
2. Bind native prompt: Published and refreshing / two owners / closes 0 and 0
3. Discard origin: Published and refreshing / discard / closes 1 and 1
4. Return from publication: Refresh complete / discard / closes 1 and 1
5. List cards: Card listed / discard / closes 1 and 1
6. Approve the listed card: Tool ran / discard / closes 2 and 1 / ran after close

## Rules that hold
PublishedOnce, NoFailedGrant, LiveSibling, AllReleased
