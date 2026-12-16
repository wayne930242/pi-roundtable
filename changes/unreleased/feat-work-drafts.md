---
type: Added
packages: [core]
---
An owner can save an editable handoff with `book.create({ work: {}, description })` and confirm it with `book.startDraft`.
Two tabs confirming the same revision start one conversation and one turn.
The ledger keeps the confirmed text in `work.initial` and sends only that text to the assigned agent.
A branch can keep a source locator for the owner without granting access to the original conversation.
