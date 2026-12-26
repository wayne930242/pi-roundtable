---
type: Added
packages: [core]
---
Plugins can now contribute a `HelperKind` to `helper_preset_list` without creating a temporary agent.
A call to `helper_create` gives the plugin a `HelperJob` and gets a `HelperRun` back.
In a task, the helper answers in the same call.
In a room, the answer returns as a new turn, even after a host restart.
Before rolling back to 0.66.1, finish or stop all room jobs: the older host can send a pending job to an agent with the same name as its kind.
