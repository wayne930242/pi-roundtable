---
type: Security
packages: [core, web]
---
If the owner loses access to a required source while a draft edit waits for the task lock, the web console now rejects the edit without adding a revision to the task history.
If access ends while the owner tries to start the draft, the console no longer reveals whether the revision is current or the draft is ready to start.
