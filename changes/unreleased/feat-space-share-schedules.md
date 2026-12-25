---
type: Added
packages: [core]
---
`ScheduleChange` and `Schedule` have `pausedFor`, a name for what a pause was made for. A resume that gives this name ends that very pause and no other, so whoever paused a schedule for a while does not undo a pause that somebody made by hand since. The built-in store keeps it in the new column `schedules.paused_for` (migration `schedules-paused-for`); a store of the host's own that ignores it goes on as before.
