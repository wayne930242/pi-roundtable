---
type: Security
packages: [core, web]
---
The web console now rechecks required account links before saving changes or returning private task data.
If an owner unlinks a required account or signs out of the current OIDC session while the core checks a task assignment, the console uses the new synchronous veto on `TaskConversation` to prevent the pending request from recording a message, starting a turn or stopping one.
