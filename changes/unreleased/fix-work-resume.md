---
type: Added
packages: [core, web]
---
Owners can resume the current conversation through `POST api/tasks/sources/:room/resume`.
The server rechecks the conversation and the owner's access before delivery, so a message cannot reach a new conversation started in another tab.
If the server saves the message but refuses delivery, the original text stays in the conversation marked `cancelled`.

Surfaces can submit a guarded message through `ConversationPort.handleGuarded` to a claim that implements `ChannelClaim.admitGuarded`.
The `record` option on `AgentServer.workSources` lets a surface save the message in the transaction that checks the owner's access and the room's identity.
