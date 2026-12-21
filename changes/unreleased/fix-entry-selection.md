---
type: Added
packages: [core]
---
Plugins can use `fixedEntrySelection(name)` to choose their own tools and groups for each fixed entry, including the coordinator when a seed marks a fixed entry.
Other rooms, group seats, and tasks keep the plugin's usual `agentSelection()`.
