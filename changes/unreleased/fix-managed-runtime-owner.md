---
type: Fixed
packages: [core]
---
Managed approvals can restore a session and check who may answer without exhausting a two-connection PostgreSQL pool.
Only the runtime executing an approved call offers Stop, including while the call waits in the queue.
An adapter can use the optional `onUnavailable` callback on `stop` to tell an authorized caller when it cannot deliver the request.
