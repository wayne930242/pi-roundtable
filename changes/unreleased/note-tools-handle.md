---
type: Added
packages: [core]
---
For plugins: `ToolTurn.handle` is the running turn as a whole. `handle.cause` says which schedule, Webhook post or report started a turn that no person's message started. `handle.turnId` is there for a turn in a task's conversation, and is the `turnId` of its messages in the task's history. `handle.onEnd` tells when the turn has ended and with which message. A surface that knows its messages' ids reports them through `OutboundReply.posted`; one that does not works as before. The types are `TurnHandle`, `TurnCause` and `TurnEnding`.
