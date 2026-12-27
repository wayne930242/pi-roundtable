---
type: Added
packages: [core, web]
---
Tools can check `ToolTurn.byMessage` for the owner's own words and use `ToolTurn.waitForOwner` to pause the turn's clock while waiting for a reply.
Space buttons and late card answers no longer look like typed messages to that check.

`TaskLedger.ownWork` lets a tool verify the owner's current assignment again under lock.
The web app excludes tasks started by Space buttons, and a background report delivered to a task now carries its author's name when no other cause was given.
