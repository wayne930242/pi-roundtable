---
type: Fixed
packages: [core]
---
The first assignment of a saved draft accepts only the confirmed handoff.
A message sent before that handoff starts now returns a conflict without entering the conversation.
Stopping the handoff before the ledger records it leaves the conversation empty.

The ledger rejects new source locators longer than 8,192 UTF-8 bytes.
