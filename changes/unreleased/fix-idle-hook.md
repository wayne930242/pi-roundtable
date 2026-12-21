---
type: Fixed
packages: [core, web]
---
Task webhooks now continue the current assignee's latest idle conversation instead of starting a new one for each post.
Closing the conversation or reassigning the task keeps later posts out of that conversation.
