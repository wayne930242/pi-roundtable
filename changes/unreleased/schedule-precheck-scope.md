---
type: Security
packages: [core, sandbox]
---
Scheduled prechecks now verify each tool call against the inputs approved when the script was saved.
If the host cannot verify a call, it skips that run without waking the agent and sends the requester a private notice when possible.
To approve different inputs or replace an old approval that recorded only tool names, save the script again with fixed arguments.
