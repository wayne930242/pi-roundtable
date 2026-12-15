---
type: Added
packages: [core]
---
Register `taskLedger()` to keep a searchable PostgreSQL task ledger for each owner and team.
`TASK_LEDGER` provides a `TaskLedger` whose `TaskLedgerView` lists `TaskSummary` records and reads each `LedgerTask` with its history and `TaskSession` links.
Assigning work and opening a session are separate `TaskChange` operations, neither of which runs a turn.
Reassignment revokes the old sessions and gives the next session the handoff summary without earlier conversations.
A stale revision raises `TaskLedgerError`.
