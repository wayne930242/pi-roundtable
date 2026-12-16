---
type: Fixed
packages: [core, web]
---
If another tab starts a new conversation while an owner's message waits, `POST api/tasks/sources/:room/resume` now refuses the message instead of sending it to the new conversation. The server checks the original conversation and the owner's access again before delivery.
