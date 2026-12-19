---
type: Added
packages: [core, web]
---
`ManagedApprovals.adapter` can now keep a login under watch after the approval request returns.
The optional `lifetime` hooks recheck the same login before dispatch and execution and release the watch when the queued operation ends.
