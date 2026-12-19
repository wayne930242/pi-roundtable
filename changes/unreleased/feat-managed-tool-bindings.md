---
type: Added
packages: [core, coding, mcp]
---
Hosts can opt in to managed approval for `repo_push` and `connector_remove` by supplying provider evidence and registering a source.
A push approval applies only to the reported commit and destination, and a removal approval cannot transfer to a new connector with the same name.
Tools can use `ToolTurn.managed` to recheck an approval after a wait, just before acting.
