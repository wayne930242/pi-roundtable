---
type: Added
packages: [web]
---
Owners can save a handoff through `POST api/tasks` and start the confirmed revision once with `POST api/tasks/:id/start`.
For a branch, the server checks the owner's source access without granting it to the assigned agent.
