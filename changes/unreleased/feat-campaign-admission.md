---
type: Added
packages: [core]
---
With `taskLedger({ campaigns: true })`, a new task conversation starts a campaign when the team dispatches its first turn.
Managers can read the opening message and the original brief with `book.campaign(conversationId)`.
Follow-ups use that brief even after the owner edits the task or the host restarts.
On the original draft assignment, the owner can confirm a revised document with `book.startNextCampaign` to start a separate conversation.
