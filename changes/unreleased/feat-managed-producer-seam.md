---
type: Added
packages: [core]
---
Both `defineTool` and session extensions can supply a `ManagedTool` that binds an approval to the registered tool, provider and target.
`ManagedApprovals` checks the surface's `ManagedAdmission` and, for scheduled or standing work, the original `ManagedOccasion` before execution.
No approval source is enabled by default.
