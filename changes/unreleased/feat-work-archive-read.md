---
type: Added
packages: [core, web]
---
Set `archivedHistoryOwnerId` to let one signed-in owner search and read archived agents’ and helpers’ web conversations through `GET api/archive/history` without restoring them.
Each start-over marks a separate conversation.
The built-in agent server now offers `AGENTS.archiveSources` to check the owner’s linked identity and the archived agents’ creation times in the same snapshot as the caller’s session.
