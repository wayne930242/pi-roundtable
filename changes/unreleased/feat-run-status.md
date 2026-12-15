---
type: Added
packages: [core]
---
When a plugin passes a ledger view to `AGENTS.team.taskConversation`, each turn updates the conversation's status card as the agent uses tools and writes its reply.
The card shows whether the turn stopped, failed or needs confirmation.
A successful reply leaves the task open.
