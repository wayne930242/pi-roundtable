---
type: Added
packages: [core]
---
The `taskLedger` plugin keeps one `TaskStatusCard` per conversation once work starts.
Managers can subscribe to changes and read the cards after a restart.
A `TaskRunLease` limits progress updates to the current turn.
Only a change to `waiting`, `blocked` or `done` moves an existing card to the end.
