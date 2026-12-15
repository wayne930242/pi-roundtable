---
type: Changed
packages: [core]
---
The runtime releases a task conversation’s Pi session after each turn, even if the turn fails or someone stops it.
The next turn resumes from the saved history and keeps any pending confirmations for that conversation.
