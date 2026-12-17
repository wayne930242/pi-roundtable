---
type: Added
packages: [core]
---
With `taskLedger({ campaigns: true })`, `book.listTodosPage` lists unfinished work for one campaign.
The first comment opens a discussion that stays with the item when it changes hands.
Only the assigned agent can call `book.completeTodo` with a result, and retrying the same submission returns the original record.
