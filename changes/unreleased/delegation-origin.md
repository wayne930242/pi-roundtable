---
type: Added
packages: [core]
---
Hosts can pass `{ delegationHandoff: true }` to `defineRoundtable` to keep `provenance: "handoff"` on success and failure reports from the built-in `delegate_task` outside named agent sessions.
The option is off by default and does not change who receives the report or where.
