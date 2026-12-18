---
type: Fixed
packages: [core]
---
After the owner unlinks a login, the coordinator can no longer use it to read task details or list and review requests to make a task standing.
`task_get` also withholds the result if the reader changes or the call is cancelled during the read.
