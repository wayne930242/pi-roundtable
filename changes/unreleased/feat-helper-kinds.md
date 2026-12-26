---
type: Added
packages: [core]
---
Plugins can now offer built-in helpers through `helper_preset_list` and `helper_create` without creating a temporary agent.
In a task, the helper answers in the same call.
In a room, the answer returns as a new turn, even after a host restart.
