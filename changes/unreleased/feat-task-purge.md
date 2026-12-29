---
type: Added
packages: [core, web]
---
Owners can delete an archived task or an ended conversation for good, through `DELETE api/tasks/:id` and `DELETE api/tasks/sources/:room`. The task's or conversation's messages, files, cards and model transcripts go with it, and nothing brings them back. `GET api/tasks` answers `purge: true` where the host can do this. Both answer `409` while something of it still runs or waits. The web README lists what a deletion does not reach, such as database backups.

An `AgentRuntime` can add `discardEnded` to remove one ended conversation. On a host whose runtime has no such method, `purge` is absent and both routes answer `404`.
