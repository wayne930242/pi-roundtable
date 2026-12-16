---
type: Fixed
packages: [web]
---
Work and archive searches could miss the first message sent in the same millisecond that a group or agent was created.
New messages now keep microsecond timestamps so a room can show that first message without including earlier messages from a room with the same name.
