---
type: Fixed
packages: [core, web]
---
If an action becomes reserved for its requester while an earlier card is open, Discord and the web console now leave that card open when anyone else tries to approve or decline it.
The requester still needs permission to answer the earlier card.

Custom surfaces that receive `ApprovalOptions.guardDecision` must check `admitNow` for both choices while the turn waits and close the card inside the guard’s callback.
After the wait, use the guard for a decline and `PromptWait.approveLate` for an approval.
