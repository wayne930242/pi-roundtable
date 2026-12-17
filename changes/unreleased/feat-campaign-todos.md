---
type: Added
packages: [core]
---
With `taskLedger({ campaigns: true })`, `book.listTodosPage` lists unfinished work for one campaign.
The first comment opens a discussion that stays with the item when it changes hands.
Assignment alone does not start a turn.
The owner or coordinator can call `book.startTodo` to give the recipient just that item and its discussion, without opening the parent conversation.
Only the assigned agent can call `book.completeTodo` with a result, and retrying the same submission returns the original record.
