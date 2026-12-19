---
type: Fixed
packages: [core]
---
A task handoff can no longer run a tool call that is waiting for approval or open a second card for it, even if the tool’s policy stops asking for approval.
A different call that needs approval gets its own card once the task saves its reply.

When an executor shuts down, its replacement on the same database pool now sees unstarted calls as stale on the first read.
Calls that another executor still owns keep their place in the queue.
