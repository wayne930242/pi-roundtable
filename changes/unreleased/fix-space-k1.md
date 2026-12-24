---
type: Added
packages: [web]
---
Rollback note for hosts with the option `spaces`: words typed in a Space and not saved stay in the browser under keys that begin with `rt-space:`. A version before this one does not know them, so a logout after a rollback leaves them on the device. Once this version runs again, the next sign-in with another login removes them. Before a rollback, ask people on shared devices to save or throw away what they typed and to log out.
