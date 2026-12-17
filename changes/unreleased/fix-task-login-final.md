---
type: Fixed
packages: [web]
---
If the owner signs out or loses access while the web API checks a task’s source or revision, the API now withholds task details and stops pending edits and handoffs.
Changes already saved stay in the task history.
