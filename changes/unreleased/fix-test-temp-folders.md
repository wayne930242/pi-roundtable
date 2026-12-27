---
type: Fixed
packages: [core]
---
`testPlugin` no longer leaves an empty folder in the system's temporary directory on every call: its attachment folder is made when a file is first kept, and `stop()` removes it. A test host removes its own default `dataDir` when it stops.
