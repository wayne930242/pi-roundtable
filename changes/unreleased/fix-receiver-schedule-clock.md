---
type: Fixed
packages: [core, web]
---
When a group name is reused, the work list no longer shows schedules created for the former group in the same millisecond as the new group.
The optional `ScheduleStore.summaries()` method preserves microseconds without changing the `Date` values returned by `all()`.
