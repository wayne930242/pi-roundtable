---
type: Added
packages: [core, web]
---
Owners can keep encrypted notes in the notebook with `WebConsoleOptions.vault.keyFile`.
Only the owner's open request returns the content.
`ConfigView` tells the owner whether the host could read its key file.
Knights see only the title, destination and format checks.
With the owner's consent, `notebook_use` sends a request to the service named on the note.
The owner can allow one request or up to twenty reads in the same turn, and stop further reads at any time.
The store now supplies `Agent.createdAt` so a new knight with the same name cannot use the old knight's consent.
