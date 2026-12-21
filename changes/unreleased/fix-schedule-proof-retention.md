---
type: Fixed
packages: [core]
---
The scheduler now removes unused proof of a scheduled run 30 days after the run finishes.
It keeps the proof if the finish time is unknown or an approval still needs it to verify a decision, a Stop request or a receipt.
