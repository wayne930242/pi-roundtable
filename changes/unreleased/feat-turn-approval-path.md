---
type: Added
packages: [core]
---
Chat surfaces can opt into managed approvals for agent conversations, group rounds and individual schedule runs by returning a `TurnApproval` for the given `SurfaceApprovalInput`.
Each agent turn publishes its own requests before the reply and warns if publication is uncertain.
Task callers retain control of publication until they save the turn.
