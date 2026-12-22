---
type: Added
packages: [core, web]
---
Set `appearance.pocket: true` in the task workspace with legacy navigation off to give each owner a private Markdown notebook.
Owners can pin, search and archive notes, see changes across open pages and create linked tasks with a description without starting a turn. A note made from a task starts with its title and description.

The `TaskLedgerView.create` guard now receives the new task ID as its second argument so callers can save a link in the same transaction.
