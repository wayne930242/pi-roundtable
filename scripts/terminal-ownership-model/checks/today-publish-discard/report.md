# Handoff

TLC reached 14 states and 14 steps. The chart draws 14 states and 14 arrows.

## Exclusive breaks
The shortest path has 2 steps:
0. Origin holds prompts / closes 0
1. Commit live prompts: Publication committed / closes 0
2. Bind native prompt: Published and refreshing / two owners / closes 0

## NoClosedOffer breaks
The shortest path has 5 steps:
0. Origin holds prompts / closes 0
1. Commit live prompts: Publication committed / closes 0
2. Bind native prompt: Published and refreshing / two owners / closes 0
3. Discard origin: Published and refreshing / discard / closes 1
4. Return from publication: Refresh complete / discard / closes 1
5. List cards: Card listed / discard / closes 1

## OneClose breaks
The shortest path has 6 steps:
0. Origin holds prompts / closes 0
1. Commit live prompts: Publication committed / closes 0
2. Bind native prompt: Published and refreshing / two owners / closes 0
3. Discard origin: Published and refreshing / discard / closes 1
4. Return from publication: Refresh complete / discard / closes 1
5. List cards: Card listed / discard / closes 1
6. Approve the listed card: Tool ran / discard / closes 2 / ran after close

## NoClosedEffect breaks
The shortest path has 6 steps:
0. Origin holds prompts / closes 0
1. Commit live prompts: Publication committed / closes 0
2. Bind native prompt: Published and refreshing / two owners / closes 0
3. Discard origin: Published and refreshing / discard / closes 1
4. Return from publication: Refresh complete / discard / closes 1
5. List cards: Card listed / discard / closes 1
6. Approve the listed card: Tool ran / discard / closes 2 / ran after close

## Rules that hold
PublishedOnce, NoFailedGrant, LiveSibling, AllReleased
