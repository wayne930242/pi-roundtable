---
type: Changed
packages: [coding]
---
`repo_task_cancel` and `CodingDesk.cancel` now require a task UUID (`taskId`) instead of a number, so an old cancellation cannot stop a different task after a restart.
Use the UUID from `repo_task_list` or `CodingDesk.start` and reload open Settings pages.
The desk explains when integration has started or a task is already stopping.
During shutdown, runs still integrating or stopping get the host's grace period to report. A worker that finished before integration keeps its original report if shutdown prevents the merge.
