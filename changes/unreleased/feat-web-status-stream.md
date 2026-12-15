---
type: Added
packages: [web]
---
With `appearance.openCoordinator` and `taskLedger()` enabled, the coordinator chat refreshes each owner’s status cards from `GET api/tasks/status` on reconnect.
The owner’s sockets receive a `task_status_changed` signal without task contents.
