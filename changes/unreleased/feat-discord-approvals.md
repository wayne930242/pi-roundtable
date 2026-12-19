---
type: Added
packages: [core]
---
The primary owner can approve a scheduled tool call from the original Discord DM reply or a linked Web session.
Both act on the same call, and Discord sends no extra message.
Hosts opt in through `DiscordServices.ownerSchedules` with `OwnerScheduleOptions` and the `OwnerSchedules` service.
