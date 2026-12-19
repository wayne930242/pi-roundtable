---
type: Fixed
packages: [core]
---
The chat surface contract now checks that a surface declaring `speakerOnly` reports the original speaker’s principal through `approvedBy` when they approve a card, without marking their press as automatic.
