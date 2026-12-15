---
type: Fixed
packages: [core, web]
---
Stop now applies only to the task turn shown when the owner pressed it, including that turn’s helpers.
If the request has been saved but has not started, Stop cancels it and keeps the message in the conversation.
Restoring a knight or starting another turn can no longer send a revoked request to the runtime.
A pending action still needs a fresh decision from the owner.
