# Handoff

TLC reached 11 states and 10 steps. The chart draws 11 states and 10 arrows.

## Exclusive breaks
The shortest path has 2 steps:
0. Origin holds prompts / closes 0
1. Commit live prompts: Publication committed / closes 0
2. Bind native prompt: Published and refreshing / two owners / closes 0

## OneClose breaks
The shortest path has 3 steps:
0. Origin holds prompts / closes 0
1. Commit live prompts: Publication committed / closes 0
2. Bind native prompt: Published and refreshing / two owners / closes 0
3. Dispose runtime: Published and refreshing / dispose / closes 2

## Rules that hold
NoClosedOffer, NoClosedEffect, PublishedOnce, NoFailedGrant, LiveSibling, AllReleased
