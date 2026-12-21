---
type: Fixed
packages: [core]
---
If a turn stops or the speaker changes after `task_create` saves a task, the tool now withholds the task details and tells the agent not to retry.
If the coordinator detects the interruption before saving, it cancels the write.
