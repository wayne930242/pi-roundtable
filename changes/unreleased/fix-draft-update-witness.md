---
type: Security
packages: [core, web]
---
If the owner loses access to a required source while a draft edit waits for the task lock, the web console now rejects the edit without adding a revision to the task history.
The console also hides version conflicts when the owner can no longer read the source of a draft they tried to start.
