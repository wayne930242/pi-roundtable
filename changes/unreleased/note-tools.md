---
type: Added
packages: [core, web]
---
Every knight works with the owner's notebook on a console with `appearance.pocket: true`: it lists, searches, reads, writes, changes, archives, restores, pins and shows notes, at once and without asking. A turn reaches the notebook of the owner it acts for; a schedule's turn that of its maker; a Webhook post's turn that of the host's one owner, and none on a host with several. Admins and members have none of these tools, and what a knight reads or writes there is hidden from other people's turns.

Each change of a knight in the notebook is recorded with what the note said before, the knight, the conversation, what started the turn (a schedule, a Webhook post or a report, by its name) and the room message the turn ended with. A change the owner types at the same time is not lost, and nothing is deleted: a knight can only archive a note.

For plugins: `ToolTurn.handle` is the running turn as a whole. `handle.cause` says which schedule, Webhook post or report started a turn that no person's message started, and `handle.onEnd` tells when the turn has ended and with which message. A surface that knows its messages' ids reports them through `OutboundReply.posted`; one that does not works as before. The types are `TurnHandle`, `TurnCause` and `TurnEnding`.
