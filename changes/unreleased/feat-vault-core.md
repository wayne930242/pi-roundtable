---
type: Added
packages: [core, web]
---
Tools can check `ToolTurn.byMessage` for the owner's own words and use `ToolTurn.waitForOwner` to pause the turn's clock while waiting for a reply.
The web app uses `ownQuestion` to distinguish answers to the owner's own work from answers to scheduled or unsolicited questions, even after the original turn ends.

`TaskLedger.ownWork` lets a tool verify the owner's current assignment again under lock.
The web app excludes tasks started by Space buttons, and a background report delivered to a task now carries its author's name when no other cause was given.
