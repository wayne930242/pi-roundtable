---
type: Added
packages: [core]
---
For plugins: the part `helperKinds` adds built-in helpers to `helper_preset_list`. `helper_create` hands your plugin a `HelperJob` and gets a `HelperRun` back; no temporary agent is made. In a task the answer comes back in the same call, in a room as a new turn, also after a restart or when another host takes the job over. With `private: true` the report follows the same privacy rules as the result of a private tool.

For surfaces: an `IntercomCard` with `stateOnly` carries only a status label instead of the request or the answer. Cards of a helper job name its handle in `peer.name`, the same on the request and on its end.

Upgrade and rollback: stop all 0.66.1 hosts before you upgrade. Before you roll back to 0.66.1, finish or stop all room jobs of helper kinds, because the older host can send a pending job to an agent with the kind's name, and finish or dismiss pending approvals, because it cannot list approvals while one carries the new mark of a handed-over turn.
