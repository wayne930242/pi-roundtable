---
type: Fixed
packages: [core, web]
---
If the sending tab disconnects after the server accepts a resumed conversation, other tabs with access now show the owner's message before the reply.
The reply no longer triggers a push notification as if nobody had asked for it.

`ConversationPort.handleGuarded` now calls the optional `onAccepted` callback after the final claim check, before the turn proceeds.
