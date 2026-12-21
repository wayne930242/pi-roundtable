---
type: Fixed
packages: [core]
---
If an assignee becomes a fixed entry before a conversation starts, pending task webhooks now wait for reassignment without logging repeated dispatch warnings.
The new assignee receives the pending posts once.

The `TaskLedger` webhook types now describe the calls available to plugins without exposing the host’s internal ledger and approval types.
