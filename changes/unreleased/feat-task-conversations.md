---
type: Added
packages: [core]
---
Plugins can call `team.taskConversation` (`OpenTaskConversation`) with a `TaskSessionResolver` to open a `TaskConversation` for a specific assignment.
Each conversation keeps its own history, queue, replies and approvals, so stopping one leaves the others running.
