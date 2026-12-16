---
type: Added
packages: [web]
---
Owners can save a handoff through `POST api/tasks` and start the confirmed revision once with `POST api/tasks/:id/start`.
A branch can refer to a conversation the owner can read, including read-only history.
The assigned agent receives only the confirmed document.
