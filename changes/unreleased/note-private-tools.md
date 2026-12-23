---
type: Added
packages: [core, web]
---
For plugins: a tool defined with `private: true` keeps each call to one person. The arguments and whatever the call ended with (a result, a refusal, an error, a stop) are hidden from other people's turns, the summary of a long conversation, the live progress line and stored transcripts, also after the plugin is removed. What the agent writes in its reply is not hidden. Tools that do not set it work as before.

For plugins: the call of a private tool belongs to the person speaking, or to the one its `run` names with `turn.keepPrivate(principalId)`. The host's own turns, such as the one a Webhook post starts, read such a result only when the tool passes `{ host: true }`, or `{ host: "sole-owner" }` to end that once the host has a second owner. The types are `PrivateToolSpec` for the tool and `PrivateToolTurn` for the turn its `run` gets; no other tool's turn has `keepPrivate`.

For plugins: `isPrivateTool` says of a tool's name whether the tool is private or one of the task ledger's, so a plugin that shows progress or transcripts to other people can leave those calls out.

On a `claude-bridge` model, which replays the stored history as it is, the core refuses another person's turn once the conversation holds a private call.
