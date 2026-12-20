---
type: Added
packages: [core, web]
---
Hosts can opt in to managed approvals for selected tools with `webConsole({ managedApprovals: { tools } })`.
The original Web card and the approval service share one decision for each tool call, even after the grace period. Approving a call starts no new turn.
Each group member's call has its own Stop target. A scheduled approval covers only the call from that run.
