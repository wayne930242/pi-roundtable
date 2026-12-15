---
type: Added
packages: [core]
---
A manager can call `TaskLedgerView.reopenSession` to reopen a completed or archived task for a specific conversation.
If the version, assignment or knight definition has changed, the task stays closed.
`TestHost.seedTaskTurn` records a request and result on a live test session without running the knight.

`TaskConversation.run` and `TaskConversation.handoff` accept an optional check that can reject a queued request before the knight starts work.
