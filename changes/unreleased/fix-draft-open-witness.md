---
type: Security
packages: [core, web]
---
For a branch that has never run, the console now rejects the first manual confirmation if the owner loses access to the source before the console saves it.
If access ends after confirmation but before dispatch, the owner keeps the confirmed branch and the knight does not start work.
