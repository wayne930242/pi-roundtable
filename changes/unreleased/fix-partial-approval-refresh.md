---
type: Fixed
packages: [core]
---
If a prompt withdrawal fails after publication, the runtime still notifies watchers to refresh the approval list and attempts the remaining withdrawals.
`ManagedOrigin.commit()` reports the first withdrawal error without undoing prompts already handed off.
