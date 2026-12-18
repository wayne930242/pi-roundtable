---
type: Security
packages: [core, web]
---
Signing out on another host before dispatch now stops the knight from acting on a pending task message, resuming a task, answering a follow-up or starting another campaign.
Signing back in as the same owner does not revive the request.
Messages already saved stay in the conversation history.
