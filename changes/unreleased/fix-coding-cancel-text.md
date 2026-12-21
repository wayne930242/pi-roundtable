---
type: Fixed
packages: [core, coding]
---
Cancelling a coding task after the worker finishes but before integration keeps the worker's report and explains why its branch was not merged.
While cancellation is pending, `repo_task_cancel` no longer promises a report or gives a premature commit count.

The `Service.abort` documentation now explains how to request the shutdown grace period when work is already stopping or only cleanup remains.
