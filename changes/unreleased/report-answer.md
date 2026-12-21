---
type: Added
packages: [core]
---
With `delegationHandoff: true`, the receiving claim can read a successful research worker’s exact answer through `turn.delegatedAnswer?.(principalId, channel)` during `background`.
The reader checks the original recipient and destination and grants no approval.
