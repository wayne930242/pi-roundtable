---
type: Fixed
packages: [core, web]
---
Discord and the web console no longer show an approval when an action becomes reserved for its requester and someone else presses Run during the grace period.
The card stays open for a valid answer.
Custom surfaces can check the press before showing approval by awaiting `ApprovalOptions.admitNow` when present.
