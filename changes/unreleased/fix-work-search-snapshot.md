---
type: Fixed
packages: [web]
---
Work and archive searches now keep the next page’s URL short even when thousands of messages are being updated or deleted.
Messages and rooms that become visible after the first page wait for a new search instead of displacing a result or causing a 404.
If the server has evicted the search or its cursor has expired, repeat the query without the cursor.
