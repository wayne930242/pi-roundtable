---
type: Fixed
packages: [core, web]
---
A late approval on an older card no longer releases a call reserved for someone else, even after the reservation ends.
Discord and the web console leave the card open when the check fails.
A refused approval no longer tells the model that the turn stopped.

Custom surfaces must use `PromptWait.approveLate` when present for a late Yes and wait for its text before showing approval or starting a turn.
`PromptWait.late` stays synchronous and returns no text for an approval that needs this check.
