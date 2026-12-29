---
type: Added
packages: [core, web]
---
`taskLedger({ reviewNewTasks: true })` has the coordinator look over each task an owner makes before any knight starts. It checks for duplicates and drafts the handoff; the owner edits and confirms it, then runs it now or keeps it for later. **New task** can also ask for a task that repeats. Off by default.
