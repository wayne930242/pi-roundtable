---
type: Fixed
packages: [web]
---
Work and archive searches now keep the next page’s URL short even when thousands of messages are being updated or deleted.
Messages and rooms that become visible after the first page wait for a new search instead of displacing a result or causing a 404.
Searches can now page through gaps left by deleted messages or reserved IDs, even when the IDs span more than 65,536 separate ranges.
Each endpoint keeps up to 256 paged searches for at most 15 minutes, sharing a budget of 65,536 room and exclusion records and 4 MiB for message ID ranges and bitmaps.
Each search counts every room and thread in its scope, including those with no matches.
If the server cannot fit a single paged search in that budget, it returns a 404 instead of a partial page.
If a search expires or the server evicts it to make room for another, repeat the query without the cursor.
