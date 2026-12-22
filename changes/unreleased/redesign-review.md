---
type: Added
packages: [core, web]
---
Only a version that knows the pause keeps to it. An older version ignores it and runs a paused schedule when its time comes. This happens after a rollback, and during an update while an older host still runs on the same database. Before a rollback, cancel the schedules that must not run; during an update, stop the older host before you pause one.

The schedule list in Discord says which schedules are paused. A host whose own `ScheduleStore` does not store `paused` refuses to pause a schedule instead of reporting it as done.

`COMPLETIONS` rejects with a `ConfigError` when the host has no such model. The models that Pi packages bring can be asked as soon as the host's services start.

A note says when its knight cannot read it because the host does not have the knight's model. The reading stops when the note's page is out of view for a few seconds and goes on when the page is back. A suggestion that would bring invisible or direction-changing characters into a paragraph is dropped.
