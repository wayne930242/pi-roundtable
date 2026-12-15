---
type: Added
packages: [web]
---
Owners can open separate conversations for the same task through `api/tasks/:id/sessions` and stop a turn in one without interrupting the others.
They can resume a completed or archived task in its original conversation, or read earlier conversations and download their files without restarting work.
If the task changes or the login expires while a request waits, the knight does not start that turn.
