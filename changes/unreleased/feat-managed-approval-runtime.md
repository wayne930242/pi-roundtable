---
type: Added
packages: [core]
---
Two identical calls in one turn can now wait for separate answers.
Plugins opt in through `AgentRuntime.managedApprovals` (`ManagedApprovals`): register a `ManagedSource` and give the turn a `ManagedOrigin`.
The source checks the target of each `ManagedCall` (`ManagedBinding`) and who may answer or stop it (`ManagedCheck`, `ManagedAccess`).
A late answer to a native prompt (`ManagedGrace`) uses the same `ManagedRef` as the `ManagedCard` it answers.
A chat message cannot release either call; turns without an origin still accept text confirmations as before.
