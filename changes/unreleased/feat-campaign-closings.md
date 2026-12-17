---
type: Added
packages: [core]
---
With `taskLedger({ campaigns: true })`, the assigned agent can call `book.closeCampaign` during its turn to record the result, evidence and unfinished work without completing the task.
An identical submission returns the original record, and the ledger rejects attempts to change it.
Managers and the current agent can use `book.closing` and `book.listClosingsPage` to look up earlier results on the same task, including those of previous assignees.
