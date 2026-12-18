---
type: Fixed
packages: [core]
---
TypeScript now rejects `confirmStandingOnce` on `TaskLedgerView.startNextCampaign` and `startCampaign`, as the ledger already did at runtime.
Only `startDraft` accepts it.
