---
type: Added
packages: [core]
---
`ScheduleChange` and `Schedule` have `pausedFor`, a name for what a pause was made for. A resume that gives this name ends that very pause and no other, so whoever paused a schedule for a while does not undo a pause that somebody made by hand since. The built-in store keeps it in the new column `schedules.paused_for` (migration `schedules-paused-for`); with a store of the host's own that ignores it, a schedule that was paused with a Space stays paused when the Space is put back, and its owner is told so.
