---
type: Fixed
packages: [core, mcp, webchat]
---
Only the original speaker can confirm a call held with `approval: "speaker"`, by card or message, even after a restart.
Older `runner-shell` holds without an audience flag also require the original speaker. If the record cannot identify them, make a fresh request.
Hosts with their own reply judge can check these restrictions with `mayConfirmSpeakerHolds` from `pi-roundtable/kit`.
