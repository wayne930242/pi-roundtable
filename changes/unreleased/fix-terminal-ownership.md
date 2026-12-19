---
type: Fixed
packages: [core]
---
A managed call that ends while queued releases its lock after the runtime signals it, without waiting for an unrelated turn to finish.
An authorized retry can then retrieve the original Stop receipt from another runtime.

Discarding a turn no longer closes a native approval prompt that the runtime has taken over.
If a status check closes the prompt before the decline reply arrives, the original writer still notifies the tool once when the decline is confirmed and the writer remains eligible.
