---
type: Added
packages: [core]
---
Pass a `TaskApprovalPolicy` to `taskLedger` to let the task owner approve a single tool call. Use `TaskApprovalLocation` to show the card in the original conversation. Approval runs that call without starting another turn or approving the next scheduled run. Stop targets the same call, even when a later turn is running.
